'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import PianoRoll from './PianoRoll';
import dynamic from 'next/dynamic';
const ScoreViewer = dynamic(() => import('./ScoreViewer'), { ssr: false });
import FallingKeys from './FallingKeys';
import ScorePages from './ScorePages';
import Practice from './Practice';
import { getPiano, midiToName } from '../lib/piano';
import { audioUrl, getJob, videoUrl, BASE } from '../lib/api';

function fmt(t) {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

const SOURCE_LABEL = {
  original: 'Original', piano: 'Piano only', backing: 'Without piano', vocals: 'Vocals',
  drums: 'Drums', bass: 'Bass', guitar: 'Guitar', other: 'Other', synth: 'Synth piano',
};
const SOURCE_ORDER = ['original', 'piano', 'backing', 'vocals', 'drums', 'bass', 'guitar', 'other'];

export default function ProjectView({ project, onBack }) {
  const { name, notes, duration, keyName, tempo, timeSig, chords, musicxml, jobId } = project;
  const stems = project.stems || [];

  const [view, setView] = useState('practice');   // the lesson comes first
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loadingInstrument, setLoadingInstrument] = useState(false);
  const [scrubbing, setScrubbing] = useState(false);
  // What is heard: the original, one separated track, or the notes played on a sampled piano.
  // Written-out lessons have no recording: they are played on the sampled piano.
  const written = project.transcribedFrom === 'written';
  const [source, setSource] = useState(jobId && !written ? 'original' : 'synth');
  const [serverAudio, setServerAudio] = useState(jobId ? null : false); // null while checking
  const [buffering, setBuffering] = useState(false);
  const [showDownloads, setShowDownloads] = useState(false);
  const [synthError, setSynthError] = useState(false);
  // Views stay loaded once opened, so going back to one is instant.
  const [visited, setVisited] = useState({ keys: true });
  const [pagesGone, setPagesGone] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [loop, setLoop] = useState(null);          // { a, b } in seconds, or { a } while waiting for the end
  const [hands, setHands] = useState({ left: true, right: true });
  const [labels, setLabels] = useState(false);
  const [easy, setEasy] = useState(false);
  const [metro, setMetro] = useState(false);
  const [copied, setCopied] = useState(false);
  const metroRef = useRef({ on: false, ctx: null, last: -1 });
  metroRef.current.on = metro;
  const hasEasy = useMemo(() => (project.notes || []).some((n) => n.easy), [project.id]);
  // Easy mode shows the melody and a simple bass: the same song, fewer notes.
  const shown = useMemo(() => (easy ? project.notes.filter((n) => n.easy) : project.notes), [easy, project.id]);
  const shownRef = useRef(shown);
  shownRef.current = shown;
  const keyRange = useMemo(() => {
    const ns = project.notes || [];
    if (!ns.length) return null;
    let lo = 127, hi = 0;
    for (const n of ns) { if (n.midi < lo) lo = n.midi; if (n.midi > hi) hi = n.midi; }
    lo = Math.max(21, Math.floor((lo - 1) / 12) * 12); hi = Math.min(108, Math.ceil((hi + 2) / 12) * 12 - 1);
    while (hi - lo < 35 && (lo > 24 || hi < 107)) { if (lo > 24) lo -= 12; else hi = Math.min(108, hi + 12); }
    return [lo, hi];
  }, [project.id]);

  function click(strong) {
    const m = metroRef.current;
    try {
      if (!m.ctx) m.ctx = new (window.AudioContext || window.webkitAudioContext)();
      const o = m.ctx.createOscillator(), g = m.ctx.createGain();
      o.frequency.value = strong ? 1600 : 1050;
      g.gain.setValueAtTime(strong ? 0.35 : 0.22, m.ctx.currentTime);
      g.gain.exponentialRampToValueAtTime(0.001, m.ctx.currentTime + 0.06);
      o.connect(g).connect(m.ctx.destination);
      o.start(); o.stop(m.ctx.currentTime + 0.07);
    } catch {}
  }

  async function share() {
    const url = `${window.location.origin}${BASE}/?song=${jobId}`;
    try { await navigator.clipboard.writeText(url); } catch { window.prompt('Copy this link', url); }
    setCopied(true); setTimeout(() => setCopied(false), 1800);
  }

  const stageRef = useRef(null);
  const videoRef = useRef(null);
  const [showVideo, setShowVideo] = useState(true);
  const hasVideo = !!project.hasVideo && !!serverAudio;
  const loopRef = useRef(null);
  loopRef.current = loop;
  const openView = (id) => { if (id === 'practice') pause(); setVisited((v) => (v[id] ? v : { ...v, [id]: true })); setView(id); };

  const rafRef = useRef(null);
  const barRef = useRef(null);
  const audioRef = useRef(null);
  const samplerRef = useRef(null);
  const sourceRef = useRef(source);
  const timeRef = useRef(0);          // live playhead, 60fps, never re-renders
  const lastPushRef = useRef(0);      // throttles React state to ~10Hz
  const scheduledRef = useRef(false); // notes go on the Transport exactly once
  const wasPlayingRef = useRef(false);
  const playingRef = useRef(false);
  sourceRef.current = source;
  playingRef.current = playing;

  const beats = project.beats || [];
  // which beats start a bar, for the stronger click
  const downbeats = useMemo(() => {
    const set = new Set();
    const ms = project.measures || [];
    let j = 0;
    for (const m of ms) { while (j < beats.length - 1 && beats[j] < m - 0.05) j++; if (Math.abs(beats[j] - m) < 0.08) set.add(j); }
    return set;
  }, [project.id]);

  const sources = useMemo(() => {
    const list = serverAudio && !written ? SOURCE_ORDER.filter((x) => x === 'original' || stems.includes(x)) : [];
    return [...list, 'synth'];
  }, [serverAudio, stems.join(',')]);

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

  // Is the audio still on the server? Projects outlive it: then only the synth piano is left.
  useEffect(() => {
    if (!jobId) return;
    let off = false;
    getJob(jobId)
      .then((j) => { if (!off) { setServerAudio(!!j && !written); if (!j) setSource('synth'); } })
      .catch(() => { if (!off) setServerAudio(true); });
    return () => { off = true; };
  }, [jobId]);

  // tear everything down when leaving the project
  useEffect(() => {
    return () => {
      cancelAnimationFrame(rafRef.current);
      audioRef.current?.pause();
      import('tone').then((Tone) => {
        Tone.Transport.stop();
        Tone.Transport.cancel();
        samplerRef.current?.releaseAll();
      }).catch(() => {});
    };
  }, [project.id]);

  // ------------------------------------------------------------- transport

  const isSynth = () => sourceRef.current === 'synth';

  async function ensureSynth() {
    setLoadingInstrument(true);
    let Tone;
    try {
      const got = await getPiano();
      Tone = got.Tone;
      samplerRef.current = got.sampler;
    } finally {
      setLoadingInstrument(false);
    }
    if (!scheduledRef.current && shownRef.current?.length) {
      Tone.Transport.cancel();
      shownRef.current.forEach((n) => {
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

  function push(t) {
    timeRef.current = t;
    lastPushRef.current = t;
    setCurrentTime(t);
  }

  async function play() {
    if (!isSynth()) {
      // If the recording will not start (it is missing, or the phone refuses it), play the notes on the piano instead
      // of doing nothing.
      const a = audioRef.current;
      let ok = false;
      if (a) { try { await a.play(); ok = true; } catch {} }
      if (!ok) { sourceRef.current = 'synth'; setSource('synth'); }
    }
    if (isSynth()) {
      if (!notes?.length) return;
      let Tone;
      try { Tone = await ensureSynth(); }
      catch { setSynthError(true); return; }
      setSynthError(false);
      Tone.Transport.seconds = Math.min(timeRef.current, duration || 0);
      Tone.Transport.start();
    }
    setPlaying(true);
    tick();
  }

  async function pause() {
    cancelAnimationFrame(rafRef.current);
    videoRef.current?.pause();
    if (isSynth()) {
      const Tone = await import('tone');
      Tone.Transport.pause();
      samplerRef.current?.releaseAll();
    } else {
      audioRef.current?.pause();
    }
    setPlaying(false);
  }

  async function seek(t) {
    const clamped = Math.max(0, Math.min(t, duration || 0));
    if (isSynth()) {
      try {
        const Tone = await import('tone');
        samplerRef.current?.releaseAll();
        Tone.Transport.seconds = clamped;
      } catch {}
    } else if (audioRef.current) {
      try { audioRef.current.currentTime = clamped; } catch {}
    }
    if (videoRef.current) { try { videoRef.current.currentTime = clamped; } catch {} }
    push(clamped);
  }

  async function skip(delta) {
    await seek((timeRef.current || 0) + delta);
  }

  async function finish() {
    cancelAnimationFrame(rafRef.current);
    try {
      const Tone = await import('tone');
      Tone.Transport.stop();
      samplerRef.current?.releaseAll();
    } catch {}
    audioRef.current?.pause();
    if (videoRef.current) { videoRef.current.pause(); try { videoRef.current.currentTime = 0; } catch {} }
    setPlaying(false);
    push(0);
    if (audioRef.current) { try { audioRef.current.currentTime = 0; } catch {} }
  }

  async function tick() {
    const Tone = await import('tone');
    cancelAnimationFrame(rafRef.current);
    lastPushRef.current = -1;
    const loop = () => {
      const a = audioRef.current;
      const t = isSynth() ? Tone.Transport.seconds : (a ? a.currentTime : 0);
      timeRef.current = t;                     // refs are free
      if (Math.abs(t - lastPushRef.current) >= 0.1) {    // ~10Hz, readout only
        lastPushRef.current = t;
        setCurrentTime(t);
      }
      const v = videoRef.current;
      if (v) {   // the picture follows the sound: nudged back only when it drifts
        if (Math.abs(v.currentTime - t) > 0.25) { try { v.currentTime = t; } catch {} }
        if (v.paused) v.play().catch(() => {});
      }
      const mt = metroRef.current;
      if (mt.on && beats.length) {
        let lo = 0, hi = beats.length - 1, bi = -1;
        while (lo <= hi) { const mid = (lo + hi) >> 1; if (beats[mid] <= t + 0.02) { bi = mid; lo = mid + 1; } else hi = mid - 1; }
        if (bi !== mt.last) {
          if (bi >= 0 && bi === mt.last + 1 && t - beats[bi] < 0.15) click(downbeats.has(bi));
          mt.last = bi;
        }
      }
      const lp = loopRef.current;
      if (lp && lp.b != null && t >= lp.b) { seek(lp.a); }
      if (isSynth() && duration && t >= duration) { finish(); return; }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }

  // Switching easy mode changes what the synth piano plays: it is scheduled again on the next play.
  useEffect(() => {
    scheduledRef.current = false;
    if (sourceRef.current === 'synth' && playingRef.current) { pause().then(() => play()); }
  }, [easy]);

  // Slower or faster without changing the pitch (the browser does the time-stretching).
  useEffect(() => {
    const a = audioRef.current;
    if (a) { a.preservesPitch = true; a.playbackRate = speed; }
    if (videoRef.current) videoRef.current.playbackRate = source === 'synth' ? 1 : speed;
  }, [speed, source, serverAudio]);

  function markLoop() {
    const t = timeRef.current || 0;
    if (!loop) setLoop({ a: t, b: null });
    else if (loop.b == null && t > loop.a + 0.5) setLoop({ a: loop.a, b: t });
    else setLoop(null);
  }

  function fullscreen() {
    const el = stageRef.current;
    if (!el) return;
    if (document.fullscreenElement) document.exitFullscreen?.();
    else (el.requestFullscreen || el.webkitRequestFullscreen)?.call(el);
  }

  const nowChord = useMemo(() => {
    if (!chords?.length) return null;
    let lo = 0, hi = chords.length - 1, ans = -1;
    while (lo <= hi) { const mid = (lo + hi) >> 1; if (chords[mid].time <= currentTime) { ans = mid; lo = mid + 1; } else hi = mid - 1; }
    return ans < 0 ? null : { name: chords[ans].name, next: chords[ans + 1]?.name };
  }, [chords, Math.floor(currentTime * 4)]);

  // Switch what is heard without losing the place in the song.
  async function changeSource(next) {
    if (next === source) return;
    const t = timeRef.current || 0;
    const was = playingRef.current;
    if (was) await pause();
    sourceRef.current = next;
    setSource(next);
    if (next === 'synth') {
      if (was) { await play(); }
      return;
    }
    const a = audioRef.current;
    if (!a) return;
    setBuffering(true);
    a.src = audioUrl(jobId, next);
    const ready = () => {
      a.removeEventListener('loadedmetadata', ready);
      try { a.currentTime = Math.min(t, a.duration || t); } catch {}
      a.playbackRate = speed;
      if (was) play();
    };
    a.addEventListener('loadedmetadata', ready);
    a.load();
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
    if (videoRef.current) { try { videoRef.current.currentTime = t; } catch {} }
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
  }, [playing, duration, source]);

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
      <button onClick={onBack} className={`inline-flex items-center gap-2 text-muted hover:text-cream text-sm transition-colors ${view === 'practice' ? 'mb-2 sm:mb-6' : 'mb-6'}`}>
        <BackIcon /> Home
      </button>

      <audio
        ref={audioRef}
        src={serverAudio && jobId && !written ? audioUrl(jobId, 'original') : undefined}
        preload="auto"
        onEnded={finish}
        onWaiting={() => setBuffering(true)}
        onCanPlay={() => setBuffering(false)}
        onPlaying={() => setBuffering(false)}
        onError={() => setBuffering(false)}
        className="hidden"
      />

      <div className={`flex items-end justify-between flex-wrap gap-3 ${view === 'practice' ? 'mb-3 sm:mb-5' : 'mb-5'}`}>
        <div className="min-w-0">
          <h2 className={`font-display break-words ${view === 'practice' ? 'text-2xl sm:text-3xl' : 'text-3xl'}`}>{name}</h2>
          <p className={`text-muted text-sm font-mono mt-1 ${view === 'practice' ? 'hidden sm:block' : ''}`}>
            {easy ? `${shown.length} of ${notes.length}` : notes.length} notes · {fmt(duration)}
            {keyName ? ` · ${keyName}` : ''}{tempo ? ` · ${tempo} BPM` : ''}{timeSig ? ` · ${timeSig}` : ''}
          </p>
        </div>
        <div className={`relative ${view === 'practice' ? 'hidden sm:block' : ''}`}>
          {serverAudio && jobId && (
            <button onClick={share}
              className="press inline-flex items-center gap-2 rounded-full border border-edge text-cream px-4 py-2.5 hover:border-amber/50 text-sm mr-2">
              {copied ? 'Link copied' : 'Share'}
            </button>
          )}
          <button onClick={() => setShowDownloads((v) => !v)}
            className="inline-flex items-center gap-2 rounded-full border border-edge text-cream px-4 py-2.5 hover:border-amber/50 transition-colors text-sm">
            <DownloadIcon /> Downloads
          </button>
          {showDownloads && (
            <div className="absolute right-0 mt-2 z-20 w-56 rounded-xl border border-edge bg-panel shadow-xl p-1.5"
              onClick={() => setShowDownloads(false)}>
              {midiUrl && <a href={midiUrl} download={name + '.mid'} className="block px-3 py-2 rounded-lg text-sm hover:bg-ink">Piano MIDI</a>}
              {xmlUrl && <a href={xmlUrl} download={name + '.musicxml'} className="block px-3 py-2 rounded-lg text-sm hover:bg-ink">Sheet music (MusicXML)</a>}
              {serverAudio && SOURCE_ORDER.filter((x) => x === 'original' || stems.includes(x)).map((x) => (
                <a key={x} href={audioUrl(jobId, x, true)} className="block px-3 py-2 rounded-lg text-sm hover:bg-ink">
                  {SOURCE_LABEL[x]} <span className="text-muted">MP3</span>
                </a>
              ))}
            </div>
          )}
        </div>
      </div>

      {project.warning && (
        <div className="mb-4 rounded-xl border border-amber2/40 bg-amber2/10 px-4 py-3 text-sm text-cream">
          {project.warning}
        </div>
      )}
      {serverAudio === false && jobId && !written && (
        <div className="mb-4 rounded-xl border border-edge bg-panel shadow-card px-4 py-3 text-sm text-muted">
          The audio for this project is no longer kept on the server, so only the synth piano can play. The notes, sheet music and MIDI are still here.
        </div>
      )}

      {synthError && source === 'synth' && (
        <div className="mb-4 rounded-xl border border-amber2/40 bg-amber2/10 px-4 py-3 text-sm text-cream">
          The piano sounds could not be loaded. Check your connection and press play again.
        </div>
      )}

      <div className={`mb-3 ${view === 'practice' ? 'hidden' : ''}`}>
        <p className="text-muted text-xs font-mono uppercase tracking-wider mb-2">Listen to</p>
        <div className="flex gap-1.5 flex-wrap">
          {sources.map((x) => (
            <button key={x} onClick={() => changeSource(x)}
              className={`px-3.5 py-1.5 rounded-full text-sm border transition-colors
                ${source === x ? 'bg-amber text-white border-amber font-medium' : 'border-edge text-muted hover:text-cream hover:border-amber/40'}`}>
              {SOURCE_LABEL[x]}
            </button>
          ))}
        </div>
      </div>

      <div className={`flex flex-wrap items-center justify-center gap-x-3 gap-y-1 md:gap-4 mb-5 rounded-2xl border border-edge bg-panel shadow-card px-4 py-3 ${view === 'practice' ? 'hidden' : ''}`}>
        <button onClick={() => skip(-10)} title="Back 10s" className="text-muted hover:text-cream transition-colors p-1.5 shrink-0">
          <Rewind />
        </button>
        <button onClick={playing ? pause : play} disabled={loadingInstrument}
          className="inline-flex items-center justify-center rounded-full bg-amber text-white w-11 h-11 hover:bg-amber2 transition-colors shrink-0 disabled:opacity-60">
          {loadingInstrument || (buffering && playing) ? <Spinner /> : playing ? <PauseIcon /> : <PlayIcon />}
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
          className="relative order-last basis-full sm:order-none sm:basis-0 flex-1 h-8 sm:h-6 flex items-center cursor-pointer group touch-none select-none"
        >
          <div className="relative h-1.5 w-full rounded-full bg-edge overflow-hidden">
            <div className="h-full bg-amber rounded-full" style={{ width: `${pct}%` }} />
            {loop && duration > 0 && (
              <div className="absolute top-0 h-full bg-cream/25"
                style={{ left: `${(loop.a / duration) * 100}%`, width: `${(((loop.b ?? loop.a) - loop.a) / duration) * 100 || 0.4}%`, minWidth: 3 }} />
            )}
          </div>
          <div
            className={`absolute rounded-full bg-amber transition-transform ${scrubbing ? 'scale-125' : 'scale-100 group-hover:scale-110'}`}
            style={{ left: `calc(${pct}% - 7px)`, width: 14, height: 14 }}
          />
        </div>

        <span className="font-mono text-xs text-muted w-11 tabular-nums shrink-0">{fmt(duration)}</span>

        <div className="flex items-center gap-1.5 shrink-0">
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))} disabled={source === 'synth'}
            title={source === 'synth' ? 'Speed works on the recorded tracks' : 'Playback speed (pitch stays the same)'}
            className="press rounded-full border border-edge bg-panel text-cream text-xs font-mono px-2.5 py-1.5 disabled:opacity-40">
            {[0.5, 0.75, 1, 1.25, 1.5].map((x) => <option key={x} value={x}>{x}×</option>)}
          </select>
          {beats.length > 0 && (
            <button onClick={() => { metroRef.current.last = -1; setMetro((v) => !v); }} title="Metronome: a click on the song's own beat"
              className={`press rounded-full border text-xs font-mono px-3 py-1.5 ${metro ? 'bg-amber text-white border-amber' : 'border-edge text-muted hover:text-cream'}`}>
              Click
            </button>
          )}
          <button onClick={markLoop} title="Loop a section: tap at the start, tap again at the end, tap a third time to clear"
            className={`press rounded-full border text-xs font-mono px-3 py-1.5 ${loop ? 'bg-amber text-white border-amber' : 'border-edge text-muted hover:text-cream'}`}>
            {!loop ? 'Loop' : loop.b == null ? 'Set end' : 'Loop on'}
          </button>
        </div>
      </div>

      {hasVideo && (
        <div className="mb-5">
          <div className={`relative rounded-2xl overflow-hidden bg-stage shadow-card ${showVideo ? '' : 'hidden'}`}>
            <video ref={videoRef} src={videoUrl(jobId)} muted playsInline preload="metadata"
              onClick={() => (playing ? pause() : play())}
              className="block w-full max-h-[46vh] object-contain cursor-pointer" />
          </div>
          <button onClick={() => setShowVideo((v) => !v)}
            className="press mt-2 rounded-full border border-edge text-xs font-mono px-3 py-1.5 text-muted hover:text-cream">
            {showVideo ? 'Hide video' : 'Show video'}
          </button>
        </div>
      )}

      <div className="flex flex-col">
      <div className={`flex flex-wrap items-center gap-3 ${view === 'practice' ? 'order-2 mt-4 sm:order-none sm:mt-0 sm:mb-4' : 'mb-4'}`}>
      <div className="flex gap-1 p-1 rounded-full bg-panel border border-edge w-fit max-w-full overflow-x-auto">
        {[['practice', 'Lesson'], ['keys', 'Watch'], ['score', 'Sheet music'], ['roll', 'Piano roll'], ['chords', 'Chords & key']].map(([id, label]) => (
          <button key={id} onClick={() => openView(id)}
            className={`px-4 py-2 rounded-full text-sm font-medium transition-colors whitespace-nowrap
              ${view === id ? 'bg-amber text-white' : 'text-muted hover:text-cream'}`}>
            {label}
          </button>
        ))}
      </div>

      {hasEasy && (
        <div className="flex p-1 rounded-full bg-panel border border-edge">
          {[[false, 'Full'], [true, 'Easy']].map(([v, label]) => (
            <button key={label} onClick={() => setEasy(v)} title={v ? 'Melody and a simple bass' : 'Every note that was played'}
              className={`press px-4 py-2 rounded-full text-sm font-medium ${easy === v ? 'bg-cream text-white' : 'text-muted hover:text-cream'}`}>
              {label}
            </button>
          ))}
        </div>
      )}
      </div>

      {view === 'practice' && <div className="order-1 sm:order-none"><Practice project={project} notes={shown} /></div>}
      </div>

      {visited.keys && (
        <div className={`rounded-2xl border border-edge bg-panel shadow-card p-3 ${view === 'keys' ? 'view-in' : 'hidden'}`}>
          <div ref={stageRef} className="relative h-[62vh] min-h-[320px] max-h-[560px] w-full rounded-xl overflow-hidden bg-stage">
            <FallingKeys notes={shown} timeRef={timeRef} playing={playing} hands={hands} labels={labels} range={keyRange} />
            {nowChord && (
              <div className="absolute top-3 left-3 flex items-baseline gap-2 pointer-events-none select-none">
                <span key={nowChord.name} className="chord-in font-display text-2xl sm:text-3xl text-white drop-shadow">{nowChord.name}</span>
                {nowChord.next && <span className="font-mono text-xs text-white/50">next {nowChord.next}</span>}
              </div>
            )}
            <button onClick={fullscreen} title="Full screen"
              className="press absolute top-3 right-3 rounded-lg bg-white/10 hover:bg-white/20 text-white p-2 backdrop-blur">
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round"><path d="M8 3H3v5M16 3h5v5M8 21H3v-5M16 21h5v-5" /></svg>
            </button>
          </div>
          <div className="flex flex-wrap items-center justify-center gap-2 pt-3">
            {[['left', 'Left hand', 'hsl(205,68%,50%)'], ['right', 'Right hand', 'hsl(150,62%,38%)']].map(([id, label, color]) => (
              <button key={id} onClick={() => setHands((h) => ({ ...h, [id]: !h[id] }))}
                className={`press inline-flex items-center gap-2 rounded-full border px-3 py-1.5 text-xs font-mono ${hands[id] ? 'border-edge text-cream' : 'border-edge text-muted opacity-50 line-through'}`}>
                <span className="w-2.5 h-2.5 rounded-full" style={{ background: color }} />{label}
              </button>
            ))}
            <button onClick={() => setLabels((v) => !v)}
              className={`press rounded-full border px-3 py-1.5 text-xs font-mono ${labels ? 'bg-amber text-white border-amber' : 'border-edge text-muted hover:text-cream'}`}>
              Note names
            </button>
            <span className="hidden sm:inline font-mono text-xs text-muted/70 ml-1">space to play · ← → to skip</span>
          </div>
        </div>
      )}

      {visited.roll && (
        <div className={`rounded-2xl border border-edge bg-panel shadow-card p-3 ${view === 'roll' ? 'view-in' : 'hidden'}`}>
          <div className="h-[340px] w-full rounded-xl overflow-hidden bg-stage">
            <PianoRoll notes={shown} duration={duration} currentTime={view === 'roll' ? currentTime : -1} />
          </div>
          <p className="text-center font-mono text-xs text-muted pt-3">low → high pitch, left → right time</p>
        </div>
      )}

      {visited.score && (
        <div className={`rounded-2xl border border-edge bg-panel shadow-card p-3 ${view === 'score' ? 'view-in' : 'hidden'}`}>
          {musicxml && serverAudio && project.scorePages?.wide && !pagesGone ? (
            <ScorePages key={easy && project.easyPages?.wide ? 'easy' : 'full'} jobId={jobId}
              pages={easy && project.easyPages?.wide ? project.easyPages : project.scorePages}
              variant={easy && project.easyPages?.wide ? 'easy' : 'full'} title={easy ? name + ' (easy)' : name} measures={project.measures}
              currentTime={currentTime} follow={playing} active={view === 'score'} onMissing={() => setPagesGone(true)} />
          ) : musicxml ? <ScoreViewer xml={musicxml} title={name} measures={project.measures} currentTime={view === 'score' ? currentTime : 0} follow={playing && view === 'score'} /> : (
            <p className="text-muted text-sm p-6 font-mono">No notes were found, so there is no sheet music for this one.</p>
          )}
          <p className="text-muted text-xs mt-3 px-1">
            {written ? 'Written out by hand' : 'Transcribed automatically'}{!written && project.transcribedFrom && project.transcribedFrom !== 'original' ? ' from the isolated piano' : ''} ({keyName}, {tempo} BPM, {timeSig}). Rhythms are simplified for reading; open the MusicXML in MuseScore to edit.
          </p>
        </div>
      )}

      {visited.chords && (
        <div className={`rounded-2xl border border-edge bg-panel shadow-card p-6 ${view === 'chords' ? 'view-in' : 'hidden'}`}>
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
                <span key={i} onClick={() => seek(c.time)}
                  className={`press cursor-pointer inline-flex items-center gap-2 rounded-lg border px-3 py-1.5 text-sm ${currentTime >= c.time && (dedupedChords[i + 1] ? currentTime < dedupedChords[i + 1].time : true) && currentTime > 0 ? 'border-amber bg-amber/10' : 'border-edge bg-ink'}`}>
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