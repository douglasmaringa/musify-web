'use client';
import { useCallback, useEffect, useRef, useState } from 'react';
import ProjectList from '../components/ProjectList';
import ProjectView from '../components/ProjectView';
import {
  listProjects, getProject, saveProject, deleteProject, renameProject,
  newId, nameFromFile,
} from '../lib/db';

const API = process.env.NEXT_PUBLIC_API || 'http://localhost:8000';

const STAGE_LABEL = {
  queued: 'Queued',
  loading_audio: 'Loading audio',
  transcribing: 'Listening to the notes',
  analyzing: 'Building notation',
  saving: 'Saving project',
  error: 'Error',
};

export default function Home() {
  const [screen, setScreen] = useState('home');   // home | new | project
  const [projects, setProjects] = useState(null); // null while loading
  const [active, setActive] = useState(null);     // full project record

  const [dragOver, setDragOver] = useState(false);
  const [stage, setStage] = useState('idle');
  const [elapsed, setElapsed] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [fileName, setFileName] = useState('');

  const inputRef = useRef(null);
  const elapsedTimer = useRef(null);

  const busy = ['queued', 'loading_audio', 'transcribing', 'analyzing', 'saving'].includes(stage);

  async function refresh() {
    try {
      setProjects(await listProjects());
    } catch (e) {
      setProjects([]);
    }
  }

  useEffect(() => { refresh(); }, []);

  useEffect(() => {
    if (busy) {
      setElapsed(0);
      elapsedTimer.current = setInterval(() => setElapsed((e) => e + 1), 1000);
    } else {
      clearInterval(elapsedTimer.current);
    }
    return () => clearInterval(elapsedTimer.current);
  }, [busy]);

  // ------------------------------------------------------------- pipeline

  async function handleFile(file) {
    if (!file) return;
    setErrorMsg('');
    setFileName(file.name);
    setStage('queued');

    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch(`${API}/transcribe`, { method: 'POST', body: fd });
      if (!res.ok) {
        let detail = `Upload failed (${res.status})`;
        try { const j = await res.json(); if (j.error) detail = j.error; } catch {}
        throw new Error(detail);
      }
      const { job_id } = await res.json();
      const jobStage = await poll(job_id);
      if (jobStage !== 'done') return;

      setStage('saving');
      const record = await buildRecord(job_id, file.name);
      await saveProject(record);
      await refresh();
      setActive(record);
      setStage('idle');
      setScreen('project');
    } catch (e) {
      setStage('error');
      setErrorMsg(e.message || 'Something went wrong');
    }
  }

  async function poll(jobId) {
    for (let i = 0; i < 900; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      let j;
      try {
        const res = await fetch(`${API}/status/${jobId}`);
        j = await res.json();
      } catch { continue; }
      if (j.status === 'error' || j.error) {
        setStage('error');
        setErrorMsg(j.error || 'Transcription failed');
        return 'error';
      }
      setStage(j.status);
      if (j.status === 'done') return 'done';
    }
    setStage('error');
    setErrorMsg('Timed out.');
    return 'error';
  }

  async function buildRecord(jobId, srcName) {
    const midiBuf = await (await fetch(`${API}/midi/${jobId}`)).arrayBuffer();

    const { Midi } = await import('@tonejs/midi');
    const midi = new Midi(midiBuf);
    const notes = [];
    midi.tracks.forEach((tr) => {
      tr.notes.forEach((n) =>
        notes.push({ midi: n.midi, time: n.time, duration: n.duration, velocity: n.velocity }),
      );
    });
    notes.sort((a, b) => a.time - b.time);

    let keyName = null, tempo = null, timeSig = null, chords = [];
    try {
      const a = await (await fetch(`${API}/analysis/${jobId}`)).json();
      keyName = a.key || null;
      tempo = a.tempo || null;
      timeSig = a.time_signature || null;
      chords = a.chords || [];
    } catch {}

    let musicxml = null;
    try {
      const x = await fetch(`${API}/musicxml/${jobId}`);
      if (x.ok) musicxml = await x.text();
    } catch {}

    const last = notes[notes.length - 1];
    return {
      id: newId(),
      name: nameFromFile(srcName),
      fileName: srcName,
      createdAt: Date.now(),
      duration: midi.duration || (last ? last.time + last.duration : 1),
      notes,
      keyName, tempo, timeSig, chords,
      midi: midiBuf,     // ArrayBuffer — IndexedDB stores this natively
      musicxml,          // string
    };
  }

  // ---------------------------------------------------------------- screens

  async function openProject(id) {
    const p = await getProject(id);
    if (!p) return;
    setActive(p);
    setScreen('project');
  }

  async function removeProject(id) {
    await deleteProject(id);
    await refresh();
  }

  async function rename(id, name) {
    await renameProject(id, name);
    await refresh();
    setActive((a) => (a && a.id === id ? { ...a, name } : a));
  }

  function goNew() {
    setStage('idle'); setErrorMsg(''); setFileName('');
    setScreen('new');
  }

  function goHome() {
    setActive(null);
    setStage('idle');
    setScreen('home');
    refresh();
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

  return (
    <main className="min-h-screen max-w-5xl mx-auto px-6 py-12 md:py-16">
      <header className="rise mb-2">
        <button
          onClick={goHome}
          className="flex items-center gap-3 text-amber/90 text-xs font-mono uppercase tracking-[0.25em] mb-4 hover:text-amber transition-colors"
        >
          <span className="w-2 h-2 rounded-full bg-amber inline-block" />
          Musify Engine
        </button>
        {screen !== 'project' && (
          <>
            <h1 className="font-display text-5xl md:text-6xl font-600 leading-[0.95] tracking-tight">
              Piano <span className="italic text-amber">to</span> Score
            </h1>
            <p className="text-muted mt-4 max-w-xl text-[15px] leading-relaxed">
              Drop a piano recording. It transcribes into playable MIDI, falling keys, sheet music,
              and a chord chart, detecting key, tempo, and time signature automatically.
            </p>
          </>
        )}
      </header>

      {screen === 'home' && (
        <ProjectList
          projects={projects}
          onOpen={openProject}
          onNew={goNew}
          onDelete={removeProject}
          onRename={rename}
        />
      )}

      {screen === 'new' && (
        <section className="mt-10">
          <button onClick={goHome} className="inline-flex items-center gap-2 text-muted hover:text-cream text-sm mb-6 transition-colors">
            <BackIcon /> All projects
          </button>

          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => !busy && inputRef.current?.click()}
            className={`rise cursor-pointer rounded-2xl border transition-all duration-300 px-8 py-16 text-center
              ${dragOver ? 'border-amber bg-amber/[0.06] scale-[1.01]' : 'border-edge bg-panel/60 hover:border-amber/40'}`}
          >
            <input ref={inputRef} type="file" accept="audio/*,video/*" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }} />
            <div className="mx-auto w-14 h-14 rounded-full border border-edge flex items-center justify-center mb-5 bg-ink/40">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="text-amber">
                <path d="M12 16V4m0 0l-4 4m4-4l4 4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M4 18v1a2 2 0 002 2h12a2 2 0 002-2v-1" strokeLinecap="round" />
              </svg>
            </div>
            <p className="font-display text-xl mb-1">{busy ? 'Working on it…' : 'Drop a piano clip here'}</p>
            <p className="text-muted text-sm">{busy ? fileName : 'or click to choose a file · audio or video'}</p>
          </div>

          {(busy || stage === 'error') && (
            <div className="rise mt-6 rounded-2xl border border-edge bg-panel/60 p-6">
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
                    Transcribing then building notation. A few minutes for a long piece is normal.
                  </p>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {screen === 'project' && active && (
        <ProjectView project={active} onBack={goHome} />
      )}

      <footer className="mt-16 pt-8 border-t border-edge/60 text-muted text-xs font-mono flex justify-between">
        <span>ByteDance model + music21</span>
        <span>{API}</span>
      </footer>
    </main>
  );
}

function BackIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>;
}