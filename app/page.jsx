'use client';
import { useEffect, useRef, useState } from 'react';
import ProjectList from '../components/ProjectList';
import ProjectView from '../components/ProjectView';
import Library from '../components/Library';
import {
  listProjects, getProject, saveProject, deleteProject, renameProject,
  newId, nameFromFile,
} from '../lib/db';

import { API, createJob, getJob, getLibrary } from '../lib/api';

const STAGE_LABEL = {
  uploading: 'Uploading',
  queued: 'Waiting in line',
  loading_audio: 'Reading the audio',
  separating: 'Isolating the piano from the mix',
  transcribing: 'Listening to the notes',
  analyzing: 'Writing the sheet music',
  saving: 'Saving project',
  error: 'Error',
};
const STAGE_ORDER = ['uploading', 'queued', 'loading_audio', 'separating', 'transcribing', 'analyzing', 'saving'];

export default function Home() {
  const [screen, setScreen] = useState('home');   // home | new | project
  const [projects, setProjects] = useState(null); // null while loading
  const [active, setActive] = useState(null);     // full project record

  const [dragOver, setDragOver] = useState(false);
  const [stage, setStage] = useState('idle');
  const [elapsed, setElapsed] = useState(0);
  const [errorMsg, setErrorMsg] = useState('');
  const [fileName, setFileName] = useState('');
  const [progress, setProgress] = useState(0);
  const [ahead, setAhead] = useState(0);
  const [mode, setMode] = useState('auto');   // auto = full song, solo = piano only
  const [library, setLibrary] = useState(null);
  const [opening, setOpening] = useState(null);

  const inputRef = useRef(null);
  const elapsedTimer = useRef(null);

  const busy = STAGE_ORDER.includes(stage);

  async function refresh() {
    try {
      setProjects(await listProjects());
    } catch (e) {
      setProjects([]);
    }
  }

  useEffect(() => { refresh(); }, []);

  // The shared library: refreshed while any of its songs is still being processed.
  useEffect(() => {
    let off = false, timer = null;
    async function load() {
      let items = [];
      try { items = await getLibrary(); } catch {}
      if (off) return;
      setLibrary(items);
      if (items.some((j) => j.status !== 'done' && j.status !== 'error')) timer = setTimeout(load, 4000);
    }
    load();
    return () => { off = true; clearTimeout(timer); };
  }, []);

  // A shared link (?song=<id>) opens that song straight away.
  useEffect(() => {
    if (projects === null) return;
    const id = new URLSearchParams(window.location.search).get('song');
    if (!id || !/^[0-9a-f]{32}$/.test(id) || window.__musifyOpened === id) return;
    window.__musifyOpened = id;
    getJob(id).then((job) => {
      if (job && job.status === 'done') openLibrary(job);
      else setErrorMsg('That shared song is no longer on the server.');
    }).catch(() => {});
  }, [projects === null]);

  async function openLibrary(job) {
    if (opening) return;
    const mine = (projects || []).find((p) => p.jobId === job.id);
    if (mine && (mine.rev || 0) === (job.rev || 0)) { openProject(mine.id); return; }
    if (mine) await deleteProject(mine.id);   // the server has a newer version of this song
    setOpening(job.id);
    try {
      const record = await buildRecord(job, job.title);
      await saveProject(record);
      await refresh();
      setActive(record);
      setScreen('project');
    } catch (e) {
      setErrorMsg('Could not open that song. Check your connection and try again.');
    } finally {
      setOpening(null);
    }
  }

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
    setProgress(0);
    setStage('uploading');

    try {
      const jobId = await createJob(file, mode, setProgress);
      setStage('queued'); setProgress(0);
      const job = await poll(jobId);
      if (!job) return;

      setStage('saving'); setProgress(1);
      const record = await buildRecord(job, file.name);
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
    let misses = 0;
    for (let i = 0; i < 3600; i++) {
      await new Promise((r) => setTimeout(r, 1500));
      let j;
      try { j = await getJob(jobId); misses = 0; }
      catch { if (++misses > 40) break; continue; }
      if (!j) { setStage('error'); setErrorMsg('The server lost this upload. Please try again.'); return null; }
      if (j.status === 'error') {
        setStage('error');
        setErrorMsg(j.error || 'Processing failed');
        return null;
      }
      if (j.status === 'done') return j;
      setStage(j.status);
      setProgress(j.progress || 0);
      setAhead(j.ahead || 0);
    }
    setStage('error');
    setErrorMsg('Lost contact with the server. Check your connection and try again.');
    return null;
  }

  async function buildRecord(job, srcName) {
    const base = `${API}/jobs/${job.id}`;
    const [notes, midiBuf, musicxml] = await Promise.all([
      fetch(`${base}/notes`).then((r) => (r.ok ? r.json() : [])),
      fetch(`${base}/midi`).then((r) => (r.ok ? r.arrayBuffer() : null)),
      job.has_score ? fetch(`${base}/musicxml`).then((r) => (r.ok ? r.text() : null)) : null,
    ]);
    return {
      id: newId(),
      jobId: job.id,
      name: nameFromFile(srcName),
      fileName: srcName,
      createdAt: Date.now(),
      duration: job.duration || 1,
      notes,
      keyName: job.key, tempo: job.tempo, timeSig: job.time_signature,
      chords: job.chords || [], measures: job.measures || [],
      stems: job.stems || [],
      scorePages: job.score_pages || null,
      rev: job.rev || 0,
      hasVideo: !!job.has_video,
      beats: job.beats || [],
      easyPages: job.easy_pages || null,
      kind: job.kind,
      transcribedFrom: job.transcribed_from, warning: job.warning,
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
    if (!busy) { setStage('idle'); setErrorMsg(''); setFileName(''); }
    setScreen('new');
  }

  function goHome() {
    setActive(null);
    if (!busy) setStage('idle');
    setScreen('home');
    refresh();
  }

  const onDrop = (e) => {
    e.preventDefault(); setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f && !busy) handleFile(f);
  };

  function fmt(t) {
    const m = Math.floor(t / 60), s = Math.floor(t % 60);
    return `${m}:${s.toString().padStart(2, '0')}`;
  }

  return (
    <main className="min-h-screen max-w-5xl mx-auto px-6 py-12 md:py-16">
      <header className="rise mb-2">
        <button
          onClick={goHome}
          className="flex items-center gap-3 text-amber text-xs font-mono uppercase tracking-[0.25em] mb-4 hover:text-amber transition-colors"
        >
          <span className="w-2 h-2 rounded-full bg-amber inline-block pulse-dot" />
          Musify
        </button>
        {screen !== 'project' && (
          <>
            <h1 className="font-display text-5xl md:text-6xl font-600 leading-[0.95] tracking-tight">
              Song <span className="italic text-amber">to</span> Score
            </h1>
            <p className="text-muted mt-4 max-w-xl text-[15px] leading-relaxed">
              Upload any song or video. Musify isolates the piano from the mix and turns it into
              falling keys, sheet music, MIDI and a chord chart, with every instrument available as its own track.
            </p>
          </>
        )}
      </header>

      {screen === 'home' && <Library items={library} opening={opening} onOpen={openLibrary} />}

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

          <div className="flex gap-1 mb-4 p-1 rounded-full bg-panel border border-edge w-fit max-w-full">
            {[['auto', 'Full song', 'isolate the piano first'], ['solo', 'Solo piano', 'skip isolation, faster']].map(([id, label, hint]) => (
              <button key={id} disabled={busy} onClick={() => setMode(id)}
                className={`px-4 py-2 rounded-full text-sm font-medium transition-colors disabled:opacity-60
                  ${mode === id ? 'bg-amber text-white' : 'text-muted hover:text-cream'}`}>
                {label}<span className={`hidden sm:inline font-normal ${mode === id ? 'text-white/80' : 'text-muted/70'}`}> · {hint}</span>
              </button>
            ))}
          </div>

          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => !busy && inputRef.current?.click()}
            className={`rise cursor-pointer rounded-2xl border transition-all duration-300 px-8 py-16 text-center
              ${dragOver ? 'border-amber bg-amber/[0.06] scale-[1.01]' : 'border-dashed border-edge bg-panel hover:border-amber/50'}`}
          >
            <input ref={inputRef} type="file" accept="audio/*,video/*" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }} />
            <div className="mx-auto w-14 h-14 rounded-full border border-edge flex items-center justify-center mb-5 bg-ink">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="text-amber">
                <path d="M12 16V4m0 0l-4 4m4-4l4 4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M4 18v1a2 2 0 002 2h12a2 2 0 002-2v-1" strokeLinecap="round" />
              </svg>
            </div>
            <p className="font-display text-xl mb-1">{busy ? 'Working on it…' : mode === 'auto' ? 'Drop a song or video here' : 'Drop a piano recording here'}</p>
            <p className="text-muted text-sm break-all">{busy ? fileName : 'or tap to choose a file · MP3, WAV, M4A, MP4, MOV and more · up to 200 MB, 12 minutes'}</p>
          </div>

          {(busy || stage === 'error') && (
            <div className="rise mt-6 rounded-2xl border border-edge bg-panel p-6">
              {stage === 'error' ? (
                <div>
                  <p className="text-amber2 font-medium mb-1">Something went wrong</p>
                  <p className="text-muted text-sm">{errorMsg}</p>
                </div>
              ) : (
                <div>
                  <div className="flex items-center justify-between mb-3 gap-3">
                    <span className="font-mono text-sm text-cream">
                      {STAGE_LABEL[stage] || stage}
                      {stage === 'queued' && ahead > 1 ? ` (${ahead - 1} ahead of you)` : ''}
                    </span>
                    <span className="font-mono text-sm text-muted tabular-nums shrink-0">
                      {['uploading', 'separating', 'transcribing'].includes(stage) ? `${Math.round(progress * 100)}% · ` : ''}{fmt(elapsed)}
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-ink overflow-hidden">
                    {['uploading', 'separating', 'transcribing'].includes(stage)
                      ? <div className="h-full rounded-full bg-amber transition-all duration-700" style={{ width: `${Math.max(3, progress * 100)}%` }} />
                      : <div className="h-full w-1/3 rounded-full shimmer" />}
                  </div>
                  <div className="flex gap-1.5 mt-4">
                    {STAGE_ORDER.filter((x) => x !== 'queued' && x !== 'saving' && (mode === 'auto' || x !== 'separating')).map((x) => (
                      <div key={x} className={`h-1 flex-1 rounded-full ${STAGE_ORDER.indexOf(x) <= STAGE_ORDER.indexOf(stage) ? 'bg-amber/70' : 'bg-edge'}`} />
                    ))}
                  </div>
                  <p className="text-muted text-xs mt-3">
                    {mode === 'auto'
                      ? 'A full song takes a few minutes: isolating the piano is the slow part. Keep this page open.'
                      : 'About a minute for a short piece, a few minutes for a long one. Keep this page open.'}
                  </p>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {screen === 'new' && !busy && <Library items={library} opening={opening} onOpen={openLibrary} />}

      {screen === 'project' && active && (
        <ProjectView project={active} onBack={goHome} />
      )}

      <footer className="mt-16 pt-8 border-t border-edge/60 text-muted text-xs font-mono flex justify-between">
        <span>Musify · v1</span>
        <span>stem isolation · transcription · notation</span>
      </footer>
    </main>
  );
}

function BackIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>;
}