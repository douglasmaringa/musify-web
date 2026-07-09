'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import PianoRoll from './PianoRoll';
import ScoreViewer from './ScoreViewer';
import FallingKeys from './FallingKeys';
import { getPiano, midiToName } from '../lib/piano';

function fmt(t) {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function ProjectView({ project, onBack }) {
  const { name, notes, duration, keyName, tempo, timeSig, chords, musicxml } = project;

  const [view, setView] = useState('keys');
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loadingInstrument, setLoadingInstrument] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);

  const rafRef = useRef(null);
  const barRef = useRef(null);
  const samplerRef = useRef(null);
  const timeRef = useRef(0);          // live playhead, 60fps, never re-renders
  const lastPushRef = useRef(0);      // throttles React state to ~10Hz
  const scheduledRef = useRef(false); // notes go on the Transport exactly once
  const wasPlayingRef = useRef(false);

  // object URLs for the download buttons, rebuilt only when the project changes
  const midiUrl = useMemo(() => {
    if (!project.midi) return null;
    return URL.createObjectURL(new Blob([project.midi], { type: 'audio/midi' }));
  }, [project.id]);

  const xmlUrl = useMemo(() => {
    if (!musicxml) return null;
    return URL.createObjectURL(new Blob([musicxml], { type: 'application/vnd.recordare.musicxml+xml' }));
  }, [project.id]);

  useEffect(() => () => {
    if (midiUrl) URL.revokeObjectURL(midiUrl);
    if (xmlUrl) URL.revokeObjectURL(xmlUrl);
  }, [midiUrl, xmlUrl]);

  // tear the transport down when leaving the project
  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      import('tone').then((Tone) => {
        Tone.Transport.stop();
        Tone.Transport.cancel();
        samplerRef.current?.releaseAll();
      }).catch(() => {});
    };
  }, [project.id]);

  // ------------------------------------------------------------- transport

  async function ensurePlayback() {
    setLoadingInstrument(true);
    const { Tone, sampler } = await getPiano();
    samplerRef.current = sampler;
    setLoadingInstrument(false);

    if (!scheduledRef.current && notes?.length) {
      Tone.Transport.cancel();
      notes.forEach((n) => {
        Tone.Transport.schedule((time) => {
          samplerRef.current?.triggerAttackRelease(
            midiToName(n.midi), Math.max(0.05, n.duration), time, n.velocity || 0.7,
          );
        }, n.time);
      });
      scheduledRef.current = true;
    }
    return Tone;
  }

  async function play() {
    if (!notes?.length) return;
    const Tone = await ensurePlayback();
    Tone.Transport.start();      // resumes from wherever the playhead sits
    setPlaying(true);
    tick();
  }

  async function pause() {
    const Tone = await import('tone');
    Tone.Transport.pause();      // position retained
    cancelAnimationFrame(rafRef.current);
    setPlaying(false);
  }

  async function seek(t) {
    const Tone = await ensurePlayback();
    const clamped = Math.max(0, Math.min(t, duration || 0));
    samplerRef.current?.releaseAll();
    Tone.Transport.seconds = clamped;
    timeRef.current = clamped;
    lastPushRef.current = clamped;
    setCurrentTime(clamped);
  }

  async function skip(delta) {
    await seek((timeRef.current || 0) + delta);
  }

  async function stopPlayback() {
    cancelAnimationFrame(rafRef.current);
    try {
      const Tone = await import('tone');
      Tone.Transport.stop();
      Tone.Transport.cancel();
      samplerRef.current?.releaseAll();
    } catch {}
    scheduledRef.current = false;
    setPlaying(false);
    timeRef.current = 0;
    lastPushRef.current = 0;
    setCurrentTime(0);
  }

  async function tick() {
    const Tone = await import('tone');
    cancelAnimationFrame(rafRef.current);
    lastPushRef.current = -1;
    const loop = () => {
      const t = Tone.Transport.seconds;
      timeRef.current = t;                     // refs are free
      if (t - lastPushRef.current >= 0.1) {    // ~10Hz, readout only
        lastPushRef.current = t;
        setCurrentTime(t);
      }
      if (duration && t >= duration) { stopPlayback(); return; }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }

  // --------------------------------------------------------------- scrubber

  function timeFromPointer(e) {
    const rect = barRef.current?.getBoundingClientRect();
    if (!rect?.width || !duration) return 0;
    const frac = Math.min(1, Math.max(0, (e.clientX - rect.left) / rect.width));
    return frac * duration;
  }

  function onScrubStart(e) {
    wasPlayingRef.current = playing;
    if (playing) pause();
    setScrubbing(true);
    const t = timeFromPointer(e);
    timeRef.current = t;         // falling keys redraws straight off the ref
    setCurrentTime(t);
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch {}
  }

  function onScrubMove(e) {
    if (!scrubbing) return;
    const t = timeFromPointer(e);
    timeRef.current = t;
    setCurrentTime(t);
  }

  async function onScrubEnd(e) {
    if (!scrubbing) return;
    setScrubbing(false);
    try { e.currentTarget.releasePointerCapture(e.pointerId); } catch {}
    await seek(timeRef.current);
    if (wasPlayingRef.current) await play();
  }

  useEffect(() => {
    function onKey(e) {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.code === 'Space') { e.preventDefault(); playing ? pause() : play(); }
      else if (e.code === 'ArrowRight') { e.preventDefault(); skip(5); }
      else if (e.code === 'ArrowLeft') { e.preventDefault(); skip(-5); }
    }
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [playing, duration]);

  const pct = duration ? Math.min(100, (currentTime / duration) * 100) : 0;

  const dedupedChords = useMemo(() => {
    if (!chords) return [];
    const out = []; let last = null;
    for (const c of chords) { if (c.name && c.name !== last) { out.push(c); last = c.name; } }
    return out;
  }, [chords]);

  // ------------------------------------------------------------------ view

  return (
    <section className="rise mt-8">
      <button onClick={onBack} className="inline-flex items-center gap-2 text-muted hover:text-cream text-sm mb-6 transition-colors">
        <BackIcon /> All projects
      </button>

      <div className="flex items-end justify-between mb-5 flex-wrap gap-3">
        <div>
          <h2 className="font-display text-3xl">{name}</h2>
          <p className="text-muted text-sm font-mono mt-1">
            {notes.length} notes · {fmt(duration)}
            {keyName ? ` · ${keyName}` : ''}{tempo ? ` · ${tempo} BPM` : ''}{timeSig ? ` · ${timeSig}` : ''}
          </p>
        </div>
        <div className="flex items-center gap-3">
          {midiUrl && (
            <a href={midiUrl} download={name + '.mid'}
              className="inline-flex items-center gap-2 rounded-full border border-edge text-cream px-4 py-2.5 hover:border-amber/50 transition-colors text-sm">
              <DownloadIcon /> MIDI
            </a>
          )}
          {xmlUrl && (
            <a href={xmlUrl} download={name + '.musicxml'}
              className="inline-flex items-center gap-2 rounded-full border border-edge text-cream px-4 py-2.5 hover:border-amber/50 transition-colors text-sm">
              <DownloadIcon /> MusicXML
            </a>
          )}
        </div>
      </div>

      <div className="flex items-center gap-3 md:gap-4 mb-5 rounded-2xl border border-edge bg-panel/40 px-4 py-3">
        <button onClick={() => skip(-10)} title="Back 10s" className="text-muted hover:text-cream transition-colors p-1.5 shrink-0">
          <Rewind />
        </button>
        <button onClick={playing ? pause : play} disabled={loadingInstrument}
          className="inline-flex items-center justify-center rounded-full bg-amber text-ink w-11 h-11 hover:bg-[#ffc266] transition-colors shrink-0 disabled:opacity-60">
          {loadingInstrument ? <Spinner /> : playing ? <PauseIcon /> : <PlayIcon />}
        </button>
        <button onClick={() => skip(10)} title="Forward 10s" className="text-muted hover:text-cream transition-colors p-1.5 shrink-0">
          <Forward />
        </button>

        <span className="font-mono text-xs text-muted w-11 text-right tabular-nums shrink-0">{fmt(currentTime)}</span>

        <div
          ref={barRef}
          onPointerDown={onScrubStart}
          onPointerMove={onScrubMove}
          onPointerUp={onScrubEnd}
          onPointerCancel={onScrubEnd}
          className="relative flex-1 h-6 flex items-center cursor-pointer group touch-none select-none"
        >
          <div className="h-1.5 w-full rounded-full bg-ink overflow-hidden">
            <div className="h-full bg-amber rounded-full" style={{ width: `${pct}%` }} />
          </div>
          <div
            className={`absolute rounded-full bg-amber transition-transform ${scrubbing ? 'scale-125' : 'scale-100 group-hover:scale-110'}`}
            style={{ left: `calc(${pct}% - 7px)`, width: 14, height: 14 }}
          />
        </div>

        <span className="font-mono text-xs text-muted w-11 tabular-nums shrink-0">{fmt(duration)}</span>
      </div>

      <div className="flex gap-1 mb-4 p-1 rounded-full bg-panel/60 border border-edge w-fit">
        {[['keys', 'Falling keys'], ['roll', 'Piano roll'], ['score', 'Sheet music'], ['chords', 'Chords & key']].map(([id, label]) => (
          <button key={id} onClick={() => setView(id)}
            className={`px-4 py-2 rounded-full text-sm font-medium transition-colors
              ${view === id ? 'bg-amber text-ink' : 'text-muted hover:text-cream'}`}>
            {label}
          </button>
        ))}
      </div>

      {view === 'keys' && (
        <div className="rounded-2xl border border-edge bg-panel/40 p-3">
          <div className="h-[520px] w-full rounded-xl overflow-hidden bg-ink">
            <FallingKeys notes={notes} timeRef={timeRef} playing={playing} />
          </div>
          <p className="text-center font-mono text-xs text-muted pt-3">
            <span className="text-[hsl(205,68%,58%)]">left hand</span>
            {' · '}
            <span className="text-[hsl(150,62%,55%)]">right hand</span>
            <span className="opacity-50">{'  ·  space to play, ← → to skip'}</span>
          </p>
        </div>
      )}

      {view === 'roll' && (
        <div className="rounded-2xl border border-edge bg-panel/40 p-3">
          <div className="h-[340px] w-full rounded-xl overflow-hidden bg-ink/60">
            <PianoRoll notes={notes} duration={duration} currentTime={currentTime} />
          </div>
          <p className="text-center font-mono text-xs text-muted pt-3">low → high pitch, left → right time</p>
        </div>
      )}

      {view === 'score' && (
        <div className="rounded-2xl border border-edge bg-panel/40 p-3">
          {musicxml ? <ScoreViewer xml={musicxml} /> : (
            <p className="text-muted text-sm p-6 font-mono">No notation was saved for this clip.</p>
          )}
          <p className="text-muted text-xs mt-3 px-1">
            Auto-transcribed notation ({keyName}, {tempo} BPM, {timeSig}). A first pass you can refine later.
          </p>
        </div>
      )}

      {view === 'chords' && (
        <div className="rounded-2xl border border-edge bg-panel/40 p-6">
          <div className="mb-5 flex gap-10 flex-wrap">
            <div>
              <p className="text-muted text-xs font-mono uppercase tracking-wider mb-1">Key</p>
              <p className="font-display text-3xl text-amber">{keyName || 'unknown'}</p>
            </div>
            <div>
              <p className="text-muted text-xs font-mono uppercase tracking-wider mb-1">Tempo</p>
              <p className="font-display text-3xl text-cream">{tempo ? tempo + ' BPM' : '—'}</p>
            </div>
            <div>
              <p className="text-muted text-xs font-mono uppercase tracking-wider mb-1">Time</p>
              <p className="font-display text-3xl text-cream">{timeSig || '—'}</p>
            </div>
          </div>
          <p className="text-muted text-xs font-mono uppercase tracking-wider mb-2">
            Chord progression ({dedupedChords.length})
          </p>
          <div className="max-h-[300px] overflow-auto pr-2">
            <div className="flex flex-wrap gap-2">
              {dedupedChords.map((c, i) => (
                <span key={i} className="inline-flex items-center gap-2 rounded-lg border border-edge bg-ink/50 px-3 py-1.5 text-sm">
                  <span className="font-mono text-muted text-xs">{fmt(c.time)}</span>
                  <span className="text-cream">{c.name}</span>
                </span>
              ))}
              {dedupedChords.length === 0 && <span className="text-muted text-sm">No chords detected.</span>}
            </div>
          </div>
        </div>
      )}
    </section>
  );
}

function PlayIcon() { return <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>; }
function PauseIcon() { return <svg width="17" height="17" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>; }
function Rewind() { return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M11 19l-9-7 9-7v14z" /><path d="M22 19l-9-7 9-7v14z" /></svg>; }
function Forward() { return <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M13 19l9-7-9-7v14z" /><path d="M2 19l9-7-9-7v14z" /></svg>; }
function BackIcon() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>; }
function DownloadIcon() { return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 4v12m0 0l-4-4m4 4l4-4M5 20h14" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
function Spinner() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" className="animate-spin">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.25" />
      <path d="M21 12a9 9 0 00-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}