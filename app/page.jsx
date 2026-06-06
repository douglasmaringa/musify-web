'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import PianoRoll from '../components/PianoRoll';
import ScoreViewer from '../components/ScoreViewer';

const API = process.env.NEXT_PUBLIC_API || 'http://localhost:8000';

const STAGE_LABEL = {
  queued: 'Queued',
  loading_audio: 'Loading audio',
  transcribing: 'Listening to the notes',
  analyzing: 'Building notation',
  done: 'Done',
  error: 'Error',
};

export default function Home() {
  const [dragOver, setDragOver] = useState(false);
  const [stage, setStage] = useState('idle');
  const [elapsed, setElapsed] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [fileName, setFileName] = useState('');

  const [notes, setNotes] = useState(null);
  const [duration, setDuration] = useState(0);
  const [midiUrl, setMidiUrl] = useState(null);

  const [keyName, setKeyName] = useState(null);
  const [tempo, setTempo] = useState(null);
  const [timeSig, setTimeSig] = useState(null);
  const [chords, setChords] = useState(null);
  const [xmlText, setXmlText] = useState(null);
  const [xmlUrl, setXmlUrl] = useState(null);

  const [view, setView] = useState('roll');
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [loadingInstrument, setLoadingInstrument] = useState(false);

  const elapsedTimer = useRef(null);
  const samplerRef = useRef(null);
  const rafRef = useRef(null);
  const inputRef = useRef(null);

  const busy = ['queued', 'loading_audio', 'transcribing', 'analyzing'].includes(stage);

  useEffect(() => {
    if (busy) {
      setElapsed(0);
      elapsedTimer.current = setInterval(() => setElapsed((e) => e + 1), 1000);
    } else {
      clearInterval(elapsedTimer.current);
    }
    return () => clearInterval(elapsedTimer.current);
  }, [busy]);

  async function handleFile(file) {
    if (!file) return;
    stopPlayback();
    setNotes(null); setMidiUrl(null); setCurrentTime(0);
    setKeyName(null); setTempo(null); setTimeSig(null); setChords(null);
    setXmlText(null); setXmlUrl(null); setView('roll');
    setErrorMsg(''); setFileName(file.name);
    setStage('queued');
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${API}/transcribe`, { method: 'POST', body: fd });
      if (!res.ok) throw new Error(`Upload failed (${res.status})`);
      const { job_id } = await res.json();
      poll(job_id);
    } catch (e) {
      setStage('error');
      setErrorMsg(e.message + ' — is the Python API running on ' + API + ' ?');
    }
  }

  async function poll(jobId) {
    for (let i = 0; i < 600; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      let j;
      try {
        const res = await fetch(`${API}/status/${jobId}`);
        j = await res.json();
      } catch { continue; }
      if (j.error) { setStage('error'); setErrorMsg(j.error); return; }
      setStage(j.status);
      if (j.status === 'done') { await loadMidi(jobId); await loadExtras(jobId); return; }
      if (j.status === 'error') { setErrorMsg(j.error || 'Transcription failed'); return; }
    }
    setStage('error'); setErrorMsg('Timed out.');
  }

  async function loadMidi(jobId) {
    const res = await fetch(`${API}/midi/${jobId}`);
    const buf = await res.arrayBuffer();
    setMidiUrl(URL.createObjectURL(new Blob([buf], { type: 'audio/midi' })));
    const { Midi } = await import('@tonejs/midi');
    const midi = new Midi(buf);
    const all = [];
    midi.tracks.forEach((tr) => {
      tr.notes.forEach((n) => all.push({ midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity }));
    });
    all.sort((a, b) => a.time - b.time);
    setNotes(all);
    setDuration(midi.duration || (all.length ? all[all.length - 1].time + all[all.length - 1].duration : 1));
  }

  async function loadExtras(jobId) {
    try {
      const a = await fetch(`${API}/analysis/${jobId}`);
      const aj = await a.json();
      setKeyName(aj.key || null);
      setTempo(aj.tempo || null);
      setTimeSig(aj.time_signature || null);
      setChords(aj.chords || []);
    } catch {}
    try {
      const x = await fetch(`${API}/musicxml/${jobId}`);
      if (x.ok) {
        const t = await x.text();
        setXmlText(t);
        setXmlUrl(URL.createObjectURL(new Blob([t], { type: 'application/vnd.recordare.musicxml+xml' })));
      }
    } catch {}
  }

  async function ensureSampler() {
    const Tone = await import('tone');
    await Tone.start();
    if (samplerRef.current) return Tone;
    setLoadingInstrument(true);
    const sampler = new Tone.Sampler({
      urls: {
        A0: 'A0.mp3', C1: 'C1.mp3', 'D#1': 'Ds1.mp3', 'F#1': 'Fs1.mp3',
        A1: 'A1.mp3', C2: 'C2.mp3', 'D#2': 'Ds2.mp3', 'F#2': 'Fs2.mp3',
        A2: 'A2.mp3', C3: 'C3.mp3', 'D#3': 'Ds3.mp3', 'F#3': 'Fs3.mp3',
        A3: 'A3.mp3', C4: 'C4.mp3', 'D#4': 'Ds4.mp3', 'F#4': 'Fs4.mp3',
        A4: 'A4.mp3', C5: 'C5.mp3', 'D#5': 'Ds5.mp3', 'F#5': 'Fs5.mp3',
        A5: 'A5.mp3', C6: 'C6.mp3', 'D#6': 'Ds6.mp3', 'F#6': 'Fs6.mp3',
        A6: 'A6.mp3', C7: 'C7.mp3', 'D#7': 'Ds7.mp3', 'F#7': 'Fs7.mp3',
        A7: 'A7.mp3', C8: 'C8.mp3',
      },
      baseUrl: 'https://tonejs.github.io/audio/salamander/',
    }).toDestination();
    samplerRef.current = sampler;
    await Tone.loaded();
    setLoadingInstrument(false);
    return Tone;
  }

  function midiToName(m) {
    const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    return names[m % 12] + (Math.floor(m / 12) - 1);
  }

  async function play() {
    if (!notes) return;
    const Tone = await ensureSampler();
    const sampler = samplerRef.current;
    Tone.Transport.cancel(); Tone.Transport.stop(); Tone.Transport.position = 0;
    notes.forEach((n) => {
      Tone.Transport.schedule((time) => {
        sampler.triggerAttackRelease(midiToName(n.midi), Math.max(0.05, n.duration), time, n.velocity || 0.7);
      }, n.time);
    });
    Tone.Transport.start();
    setPlaying(true);
    tick();
  }

  async function tick() {
    const Tone = await import('tone');
    cancelAnimationFrame(rafRef.current);
    const loop = () => {
      const t = Tone.Transport.seconds;
      setCurrentTime(t);
      if (t >= duration) { stopPlayback(); return; }
      rafRef.current = requestAnimationFrame(loop);
    };
    rafRef.current = requestAnimationFrame(loop);
  }

  async function pause() {
    const Tone = await import('tone');
    Tone.Transport.pause();
    cancelAnimationFrame(rafRef.current);
    setPlaying(false);
  }

  async function stopPlayback() {
    cancelAnimationFrame(rafRef.current);
    try { const Tone = await import('tone'); Tone.Transport.stop(); Tone.Transport.cancel(); } catch {}
    setPlaying(false);
    setCurrentTime(0);
  }

  const onDrop = useCallback((e) => {
    e.preventDefault(); setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) handleFile(f);
  }, []);

  function fmt(t) {
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  const dedupedChords = (() => {
    if (!chords) return [];
    const out = []; let last = null;
    for (const c of chords) { if (c.name && c.name !== last) { out.push(c); last = c.name; } }
    return out;
  })();

  return (
    <main className="min-h-screen max-w-5xl mx-auto px-6 py-12 md:py-16">
      <header className="rise mb-10">
        <div className="flex items-center gap-3 text-amber/90 text-xs font-mono uppercase tracking-[0.25em] mb-4">
          <span className="w-2 h-2 rounded-full bg-amber inline-block" />
          Musify Engine · Local
        </div>
        <h1 className="font-display text-5xl md:text-6xl font-600 leading-[0.95] tracking-tight">
          Piano <span className="italic text-amber">to</span> Score
        </h1>
        <p className="text-muted mt-4 max-w-xl text-[15px] leading-relaxed">
          Drop a piano recording. It transcribes on your machine into playable MIDI, sheet music,
          and a chord chart, detecting the key, tempo, and time signature automatically.
        </p>
      </header>

      <section
        onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
        onDragLeave={() => setDragOver(false)}
        onDrop={onDrop}
        onClick={() => !busy && inputRef.current?.click()}
        className={`rise cursor-pointer rounded-2xl border transition-all duration-300 px-8 py-12 text-center
          ${dragOver ? 'border-amber bg-amber/[0.06] scale-[1.01]' : 'border-edge bg-panel/60 hover:border-amber/40'}`}
        style={{ animationDelay: '0.06s' }}
      >
        <input ref={inputRef} type="file" accept="audio/*" className="hidden"
          onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }} />
        <div className="mx-auto w-14 h-14 rounded-full border border-edge flex items-center justify-center mb-5 bg-ink/40">
          <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="text-amber">
            <path d="M12 16V4m0 0l-4 4m4-4l4 4" strokeLinecap="round" strokeLinejoin="round" />
            <path d="M4 18v1a2 2 0 002 2h12a2 2 0 002-2v-1" strokeLinecap="round" />
          </svg>
        </div>
        <p className="font-display text-xl mb-1">{busy ? 'Working on it…' : 'Drop a piano clip here'}</p>
        <p className="text-muted text-sm">{busy ? fileName : 'or click to choose a file · MP3, WAV, M4A'}</p>
      </section>

      {(busy || stage === 'error') && (
        <section className="rise mt-6 rounded-2xl border border-edge bg-panel/60 p-6">
          {stage === 'error' ? (
            <div>
              <p className="text-amber2 font-medium mb-1">Something went wrong</p>
              <p className="text-muted text-sm">{errorMsg}</p>
            </div>
          ) : (
            <div>
              <div className="flex items-center justify-between mb-3">
                <span className="font-mono text-sm text-cream">{STAGE_LABEL[stage] || stage}</span>
                <span className="font-mono text-sm text-muted">{fmt(elapsed)}</span>
              </div>
              <div className="h-2 rounded-full bg-ink overflow-hidden">
                <div className="h-full w-1/3 rounded-full shimmer" />
              </div>
              <p className="text-muted text-xs mt-3">
                Transcribing then building notation on CPU. A few minutes for a long piece is normal.
              </p>
            </div>
          )}
        </section>
      )}

      {notes && stage === 'done' && (
        <section className="rise mt-8">
          <div className="flex items-end justify-between mb-4 flex-wrap gap-3">
            <div>
              <h2 className="font-display text-2xl">{fileName.replace(/\.[^.]+$/, '')}</h2>
              <p className="text-muted text-sm font-mono mt-1">
                {notes.length} notes · {fmt(duration)}{keyName ? ` · ${keyName}` : ''}{tempo ? ` · ${tempo} BPM` : ''}{timeSig ? ` · ${timeSig}` : ''}
              </p>
            </div>
            <div className="flex items-center gap-3">
              <button onClick={playing ? pause : play}
                className="inline-flex items-center gap-2 rounded-full bg-amber text-ink font-semibold px-5 py-2.5 hover:bg-[#ffc266] transition-colors">
                {loadingInstrument ? 'Loading piano…' : playing ? (<><PauseIcon /> Pause</>) : (<><PlayIcon /> Play</>)}
              </button>
              {midiUrl && (
                <a href={midiUrl} download={fileName.replace(/\.[^.]+$/, '') + '.mid'}
                  className="inline-flex items-center gap-2 rounded-full border border-edge text-cream px-4 py-2.5 hover:border-amber/50 transition-colors text-sm">
                  <DownloadIcon /> MIDI
                </a>
              )}
              {xmlUrl && (
                <a href={xmlUrl} download={fileName.replace(/\.[^.]+$/, '') + '.musicxml'}
                  className="inline-flex items-center gap-2 rounded-full border border-edge text-cream px-4 py-2.5 hover:border-amber/50 transition-colors text-sm">
                  <DownloadIcon /> MusicXML
                </a>
              )}
            </div>
          </div>

          <div className="flex gap-1 mb-4 p-1 rounded-full bg-panel/60 border border-edge w-fit">
            {[['roll', 'Piano roll'], ['score', 'Sheet music'], ['chords', 'Chords & key']].map(([id, label]) => (
              <button key={id} onClick={() => setView(id)}
                className={`px-4 py-2 rounded-full text-sm font-medium transition-colors
                  ${view === id ? 'bg-amber text-ink' : 'text-muted hover:text-cream'}`}>
                {label}
              </button>
            ))}
          </div>

          {view === 'roll' && (
            <div className="rounded-2xl border border-edge bg-panel/40 p-3">
              <div className="h-[340px] w-full rounded-xl overflow-hidden bg-ink/60">
                <PianoRoll notes={notes} duration={duration} currentTime={currentTime} />
              </div>
              <div className="flex items-center justify-between px-1 pt-3 font-mono text-xs text-muted">
                <span>{fmt(currentTime)}</span>
                <span>low → high pitch, left → right time</span>
                <span>{fmt(duration)}</span>
              </div>
            </div>
          )}

          {view === 'score' && (
            <div className="rounded-2xl border border-edge bg-panel/40 p-3">
              {xmlText ? <ScoreViewer xml={xmlText} /> : (
                <p className="text-muted text-sm p-6 font-mono">No notation returned for this clip.</p>
              )}
              <p className="text-muted text-xs mt-3 px-1">
                Auto-transcribed notation ({keyName}, {tempo} BPM, {timeSig}). A first pass you can refine in the editor later.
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
      )}

      <footer className="mt-16 pt-8 border-t border-edge/60 text-muted text-xs font-mono flex justify-between">
        <span>ByteDance model + music21 · running locally</span>
        <span>{API}</span>
      </footer>
    </main>
  );
}

function PlayIcon() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>; }
function PauseIcon() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M6 5h4v14H6zM14 5h4v14h-4z" /></svg>; }
function DownloadIcon() { return <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8"><path d="M12 4v12m0 0l-4-4m4 4l4-4M5 20h14" strokeLinecap="round" strokeLinejoin="round" /></svg>; }
