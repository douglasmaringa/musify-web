'use client';
import { useEffect, useRef, useState } from 'react';
import ProjectList from '../components/ProjectList';
import ProjectView from '../components/ProjectView';
import Library from '../components/Library';
import {
  listProjects, getProject, saveProject, deleteProject, renameProject,
  newId, nameFromFile,
} from '../lib/db';

import { reportProblem } from '../lib/api';
import HeroDemo from '../components/HeroDemo';
import Recorder from '../components/Recorder';
import { API, BRAND, createJob, getJob, getLibrary, getMe, track, startCheckout, restorePack, confirmPaid } from '../lib/api';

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
  const [me, setMe] = useState(null);              // uploads left, pack price
  const [notice, setNotice] = useState('');
  const [payBusy, setPayBusy] = useState(false);
  const [email, setEmail] = useState('');
  const [showRestore, setShowRestore] = useState(false);

  const loadMe = () => getMe().then((m) => m && setMe(m)).catch(() => {});

  // First paint: who is here, where they came from, and whether they are returning from the payment page.
  useEffect(() => {
    track('visit');
    const q = new URLSearchParams(window.location.search);
    const paid = q.get('paid');
    if (paid) {
      confirmPaid(paid).then((r) => {
        if (r && r.ok) { setMe(r); setNotice('Thank you. Everything is unlocked: every song, and as many of your own as you like.'); setScreen('new'); }
        else { setNotice('We could not confirm that payment yet. If you were charged, reload this page in a minute.'); loadMe(); }
      }).catch(() => loadMe());
      window.history.replaceState({}, '', window.location.pathname);
    } else {
      if (q.get('cancelled')) { track('checkout_cancelled'); window.history.replaceState({}, '', window.location.pathname); }
      loadMe();
    }
  }, []);

  // The lesson screen asks for "what next": more songs (the pack, unless it is already theirs) or their own song.
  useEffect(() => {
    const next = (e) => {
      track('next_click', { detail: e.detail });
      setActive(null); setScreen(e.detail === 'own' ? 'new' : 'home'); window.scrollTo(0, 0);
      if (e.detail === 'songs' && !(meRef.current && meRef.current.bought > 0)) { setOffer({}); setOfferWhy(false); track('paywall_view', { detail: 'after_lesson' }); }
    };
    // After a win (a whole song, or the first whole part) the offer comes up over the lesson, for those who have not
    // bought. A finished part prompts it once only; a finished song every time.
    const won = (e) => {
      if (meRef.current && meRef.current.bought > 0) return;
      if (e.detail === 'step') {
        try { if (localStorage.getItem('offer.step')) return; localStorage.setItem('offer.step', '1'); } catch { return; }
      }
      setTimeout(() => { setOffer({ won: e.detail }); setOfferWhy(false); track('paywall_view', { detail: e.detail === 'song' ? 'lesson_finished' : 'step_finished' }); }, e.detail === 'song' ? 900 : 1600);
    };
    window.addEventListener('playnotos:next', next);
    window.addEventListener('playnotos:won', won);
    return () => { window.removeEventListener('playnotos:next', next); window.removeEventListener('playnotos:won', won); };
  }, []);

  async function buy() {
    setPayBusy(true); setErrorMsg('');
    try { const { url } = await startCheckout(); window.location.href = url; }
    catch (e) { setNotice(e.message); setPayBusy(false); }
  }

  async function restore() {
    setPayBusy(true);
    try {
      const r = await restorePack(email);
      setMe(r);
      setNotice(r.ok ? `Found your songs: you have ${r.left} to use.` : 'No purchase was found for that email. Use the one you typed on the payment page.');
      track(r.ok ? 'restored' : 'restore_try');
    } catch (e) { setNotice(e.message); }
    setPayBusy(false);
  }

  const out = me && me.left <= 0;
  const meRef = useRef(null);
  meRef.current = me;
  const price = me ? `$${(me.pack_cents / 100).toFixed(2)}` : '';

  const inputRef = useRef(null);
  const screenRef = useRef('home');
  screenRef.current = screen;
  if (typeof window !== 'undefined') window.__screen = screen === 'project' ? 'lesson' : screen === 'new' ? 'add-song' : 'home';
  const [reporting, setReporting] = useState(false);
  const [reportText, setReportText] = useState('');
  const [why, setWhy] = useState(false);
  const [offer, setOffer] = useState(null);   // a song-pack lesson someone tapped
  const [offerWhy, setOfferWhy] = useState(false);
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
      track('lesson_open');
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
    if (out) { track('paywall_view'); return; }
    setErrorMsg('');
    setFileName(file.name);
    setProgress(0);
    setStage('uploading');
    // What kind of file people bring, and what goes wrong, so a failed upload is never a mystery.
    const kind = `${(file.name.split('.').pop() || '?').toLowerCase().slice(0, 6)} ${Math.round(file.size / 1048576)}MB`;
    track('upload_start', { detail: kind });

    try {
      const jobId = await createJob(file, mode, setProgress);
      setStage('queued'); setProgress(0);
      const job = await poll(jobId);
      if (!job) return;

      setStage('saving'); setProgress(1);
      const record = await buildRecord(job, file.name);
      await saveProject(record);
      await refresh();
      setStage('idle');
      track('song_ready');
      // Someone practising a lesson while their song was made is told it is ready, not pulled out of the lesson.
      if (screenRef.current === 'project') setNotice(`"${record.name}" is ready. Go Home and find it under Your songs.`);
      else { setActive(record); setScreen('project'); }
      loadMe();
    } catch (e) {
      loadMe();
      if (e.needsPack) { setStage('idle'); return; }
      setStage('error');
      setErrorMsg(e.message || 'Something went wrong');
      track('upload_error', { detail: `${kind}: ${(e.message || 'unknown').slice(0, 70)}` });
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
        track('upload_error', { detail: `processing: ${(j.error || 'failed').slice(0, 80)}` });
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
    if (typeof window !== 'undefined') window.scrollTo(0, 0);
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
    <main className="min-h-screen max-w-5xl mx-auto px-4 sm:px-6 py-8 md:py-16 overflow-x-hidden">
      <header className="rise mb-2">
        <button
          onClick={goHome}
          className="flex items-center gap-3 text-amber text-xs font-mono uppercase tracking-[0.25em] mb-4 hover:text-amber transition-colors"
        >
          <span className="w-2 h-2 rounded-full bg-amber inline-block pulse-dot" />
          {BRAND}
        </button>
        {screen !== 'project' && (
          <>
            <div className={screen === 'home' ? 'grid gap-8 md:grid-cols-[1.05fr_0.95fr] md:items-center' : ''}>
              <div>
                {screen === 'home' ? (
                  <>
                    <h1 className="font-display text-[44px] md:text-6xl font-600 leading-[0.98] tracking-tight">
                      Upload <span className="italic text-amber">any piano song</span>. Learn to play it.
                    </h1>
                    <p className="text-muted mt-4 max-w-xl text-[15px] leading-relaxed">
                      Give {BRAND} a song you love, as a file, a video or a recording from your phone. It listens to the piano
                      and turns it into your own lesson: falling keys that wait for you, one hand at a time, with feedback
                      after every try. No teacher, no sheet music needed.
                    </p>
                  </>
                ) : (
                  <>
                    <h1 className="font-display text-3xl sm:text-4xl font-600 leading-tight tracking-tight">Add your song</h1>
                    <p className="text-muted mt-2 max-w-xl text-[15px] leading-relaxed">
                      Choose a file or record the song, and it becomes your own piano lesson in a few minutes.
                    </p>
                  </>
                )}
                {screen === 'home' && (
                  <>
                    <div className="flex flex-wrap items-center gap-3 mt-6">
                      <button onClick={() => { track('add_song_click', { detail: 'hero' }); goNew(); }} className="press rounded-full bg-amber text-white font-medium px-7 py-3.5 text-[17px] shadow-card">
                        Upload your song{me && !me.bought && me.left > 0 ? ' · free' : ''}
                      </button>
                      {library && library.find((j) => j.status === 'done') && (
                        <button onClick={() => { track('hero_start'); openLibrary(library.find((j) => j.status === 'done')); }} className="press rounded-full border border-edge bg-panel font-medium px-6 py-3.5">
                          {opening ? 'Opening…' : 'Try a lesson first'}
                        </button>
                      )}
                    </div>
                    <p className="text-muted text-sm mt-3">
                      {me && me.bought ? 'Everything is unlocked: upload as many songs as you like' : 'Your first song is free · no account · works on phone, tablet and computer'}
                    </p>
                  </>
                )}
              </div>
              {screen === 'home' && <HeroDemo />}
            </div>
            {screen === 'home' && (
              <div className="grid gap-3 sm:grid-cols-3 mt-10">
                {[['1', 'Upload any song', 'A file, a video, or a recording of the song playing. Or start with a ready-made lesson.'],
                  ['2', 'Follow the keys', 'Each part is taught in four steps: listen, right hand, left hand, then together.'],
                  ['3', 'Get feedback', 'The lesson waits for you, shows the notes you missed and gives stars when a part is yours.']].map(([n, t, d]) => (
                  <div key={n} className="rounded-2xl border border-edge bg-panel p-4 sm:p-5 flex sm:block gap-3.5">
                    <span className="inline-flex shrink-0 w-8 h-8 items-center justify-center rounded-full bg-amber text-white font-medium text-sm">{n}</span>
                    <div>
                      <p className="font-display text-xl sm:mt-3 leading-tight">{t}</p>
                      <p className="text-muted text-sm mt-1 leading-relaxed">{d}</p>
                    </div>
                  </div>
                ))}
              </div>
            )}
            {notice && <p className="mt-5 rounded-xl border border-amber/40 bg-amber/[0.07] px-4 py-3 text-sm max-w-xl">{notice}</p>}
          </>
        )}
      </header>

      {screen === 'home' && <Library items={library} opening={opening} onOpen={openLibrary} unlocked={!!(me && me.bought > 0)} price={price}
        onLocked={(j) => { setOffer(j || {}); setOfferWhy(false); track('paywall_view', { detail: j ? 'library' : 'unlock_all' }); }} />}

      {screen === 'home' && (
        <ProjectList
          projects={projects}
          onOpen={openProject}
          onNew={goNew}
          onDelete={removeProject}
          onRename={rename}
        />
      )}

      {screen === 'home' && me && (
        <section className="mt-12 rounded-3xl border border-edge bg-panel p-6 sm:p-8 grid gap-6 md:grid-cols-2 md:items-center">
          <div>
            <p className="text-amber text-xs font-mono uppercase tracking-[0.2em]">Simple price</p>
            <h2 className="font-display text-3xl mt-2">{me.bought ? 'Everything is yours' : `Your first song is free. Then ${price} unlocks everything, for good.`}</h2>
            <p className="text-muted text-sm mt-2 leading-relaxed">
              One payment, no subscription. Upload as many songs as you like, and every ready-made song is open too.
            </p>
          </div>
          <ul className="text-sm space-y-2.5">
            {['Unlimited songs of your own, each turned into a step-by-step lesson', 'Every ready-made song unlocked', 'Sheet music and MIDI for every song, ready to download', 'Easy and full versions, slow practice and a wait-for-me mode'].map((t) => (
              <li key={t} className="flex gap-2.5"><span className="text-emerald-600 font-bold">✓</span><span>{t}</span></li>
            ))}
            <li className="pt-2">
              <button onClick={() => { track('add_song_click', { detail: 'price_block' }); goNew(); }} className="press rounded-full bg-amber text-white font-medium px-6 py-3">Upload your song</button>
            </li>
          </ul>
        </section>
      )}

      {screen === 'new' && (
        <section className="mt-10">
          <button onClick={goHome} className="inline-flex items-center gap-2 text-muted hover:text-cream text-sm mb-6 transition-colors">
            <BackIcon /> Home
          </button>

          {out && !busy && (
            <div className="rise mb-6 rounded-2xl border border-amber/50 bg-amber/[0.06] p-6 max-w-xl">
              <p className="font-display text-3xl">Unlock everything, for good</p>
              <p className="text-muted text-sm mt-2 leading-relaxed">
                You have used your free song. {price}, once, opens unlimited songs of your own and every ready-made song: less than a single piano lesson.
              </p>
              <ul className="text-sm space-y-2 mt-4">
                {['As many songs or videos as you like, for good', 'A full lesson for each: listen, right hand, left hand, together', 'Sheet music and MIDI to download and keep', 'No subscription. Your lessons do not expire'].map((t) => (
                  <li key={t} className="flex gap-2.5"><span className="text-emerald-600 font-bold">✓</span><span>{t}</span></li>
                ))}
              </ul>
              <div className="flex flex-wrap items-center gap-3 mt-5">
                <button onClick={buy} disabled={payBusy || !me.payments} className="press rounded-full bg-amber text-white font-medium px-6 py-3 disabled:opacity-60">
                  {payBusy ? 'One moment…' : `Unlock everything · ${price}`}
                </button>
                <button onClick={() => setShowRestore((v) => !v)} className="text-muted hover:text-cream text-sm underline underline-offset-4">Already paid?</button>
                <button onClick={() => setWhy(true)} className="text-muted hover:text-cream text-sm underline underline-offset-4">Not now</button>
              </div>
              {why && (
                <div className="mt-5 pt-4 border-t border-edge">
                  <p className="text-sm font-medium mb-3">No problem. What stopped you? One tap helps us improve.</p>
                  <div className="flex flex-wrap gap-2">
                    {[['price', 'The price'], ['not_sure', 'Not sure it works on my song'], ['lessons_enough', 'The free lessons are enough'], ['just_looking', 'Just looking']].map(([id, label]) => (
                      <button key={id} onClick={() => { track('survey', { detail: id }); setWhy(false); setNotice('Thank you. The ready-made lessons stay free.'); goHome(); }}
                        className="press rounded-full border border-edge px-4 py-2 text-sm hover:border-amber/50">{label}</button>
                    ))}
                  </div>
                </div>
              )}
              {!me.payments && <p className="text-muted text-xs mt-3">Payments open soon.</p>}
              {showRestore && (
                <div className="flex flex-wrap gap-2 mt-4">
                  <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} placeholder="Email used when paying"
                    className="flex-1 min-w-[200px] rounded-full border border-edge bg-panel px-4 py-2.5 text-sm" />
                  <button onClick={restore} disabled={payBusy || !email.includes('@')} className="press rounded-full border border-edge px-5 py-2.5 text-sm disabled:opacity-60">Find my songs</button>
                </div>
              )}
            </div>
          )}
          {me && !out && <p className="text-muted text-sm font-mono mb-4">{me.bought ? 'Unlimited songs: everything is unlocked' : 'Your first song is free'}</p>}

          {!busy && !out && (
            <div className="flex flex-wrap gap-3 mb-4">
              <button onClick={() => { track('choose_file_click'); inputRef.current?.click(); }} className="press rounded-full bg-amber text-white font-medium px-7 py-3.5 text-[17px] shadow-card">Choose a file</button>
              <button onClick={() => { track('record_click'); document.getElementById('recorder')?.scrollIntoView({ behavior: 'smooth', block: 'center' }); }} className="press rounded-full border border-edge bg-panel font-medium px-6 py-3.5">Record it instead</button>
            </div>
          )}
          <div className={`flex flex-wrap items-center gap-x-3 gap-y-2 mb-4 ${out && !busy ? 'hidden' : ''}`}>
            <span className="text-sm text-muted">What is in the song?</span>
            <div className="flex gap-1 p-1 rounded-full bg-panel border border-edge w-fit max-w-full">
              {[['auto', 'Piano with singing or a band'], ['solo', 'Piano on its own']].map(([id, label]) => (
                <button key={id} disabled={busy} onClick={() => setMode(id)}
                  className={`px-3.5 py-1.5 rounded-full text-[13px] font-medium transition-colors disabled:opacity-60
                    ${mode === id ? 'bg-[#1c1a22] text-white' : 'text-muted hover:text-cream'}`}>
                  {label}
                </button>
              ))}
            </div>
          </div>

          <div
            onDragOver={(e) => { e.preventDefault(); setDragOver(true); }}
            onDragLeave={() => setDragOver(false)}
            onDrop={onDrop}
            onClick={() => !busy && inputRef.current?.click()}
            className={`${out && !busy ? 'hidden ' : ''}rise cursor-pointer rounded-2xl border transition-all duration-300 px-6 py-8 sm:px-8 sm:py-14 text-center
              ${dragOver ? 'border-amber bg-amber/[0.06] scale-[1.01]' : 'border-dashed border-edge bg-panel hover:border-amber/50'}`}
          >
            <input ref={inputRef} type="file" accept="audio/*,video/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.oga,.opus,.wma,.aiff,.aif,.amr,.caf,.mka,.ac3,.mp4,.m4v,.mov,.webm,.mkv,.avi,.wmv,.3gp,.flv,.mpg,.mpeg,.ts" className="hidden"
              onChange={(e) => { const f = e.target.files?.[0]; if (f) handleFile(f); e.target.value = ''; }} />
            <div className="mx-auto w-14 h-14 rounded-full border border-edge flex items-center justify-center mb-5 bg-ink">
              <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="text-amber">
                <path d="M12 16V4m0 0l-4 4m4-4l4 4" strokeLinecap="round" strokeLinejoin="round" />
                <path d="M4 18v1a2 2 0 002 2h12a2 2 0 002-2v-1" strokeLinecap="round" />
              </svg>
            </div>
            <p className="font-display text-xl mb-1">{busy ? 'Working on it…' : 'Tap here to choose a song or video'}</p>
            <p className={`text-muted text-sm ${busy ? "break-all" : ""}`}>{busy ? fileName : 'Any sound or video file works: MP3, M4A, WAV, MP4, MOV, a voice memo, a screen recording. Up to 200 MB and 12 minutes.'}</p>
          </div>

          {!busy && !out && <div id="recorder"><Recorder disabled={busy} onRecorded={handleFile} /></div>}
          {!busy && !out && library && (
            <div className="mt-6">
              <p className="text-sm text-muted mb-2">No song on this device right now? Start with one of these, free:</p>
              <div className="flex flex-wrap gap-2">
                {library.filter((j) => j.status === 'done' && !j.premium).slice(0, 4).map((j) => (
                  <button key={j.id} onClick={() => { track('fallback_lesson'); openLibrary(j); }} className="press rounded-full border border-edge bg-panel px-4 py-2 text-sm hover:border-amber/50">{j.title.replace(/ \(.*\)$/, '')}</button>
                ))}
              </div>
            </div>
          )}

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
                      ? 'A full song takes about 10 minutes: finding the piano in the mix is the slow part. Keep this tab open and try a ready-made lesson below while you wait. We will tell you when your song is ready.'
                      : 'A few minutes for a solo piano piece. Keep this tab open and try a ready-made lesson below while you wait.'}
                  </p>
                </div>
              )}
            </div>
          )}
        </section>
      )}

      {screen === 'new' && <Library items={library} opening={opening} onOpen={openLibrary} unlocked={!!(me && me.bought > 0)} price={price}
        onLocked={(j) => { setOffer(j || {}); setOfferWhy(false); track('paywall_view', { detail: j ? 'library' : 'unlock_all' }); }} />}

      {screen === 'project' && active && (
        <ProjectView project={active} onBack={goHome} />
      )}

      {offer && me && (
        <div className="fixed inset-0 z-50 bg-black/50 flex items-end sm:items-center justify-center p-0 sm:p-6" onClick={() => setOffer(null)}>
          <div className="rise w-full sm:max-w-lg rounded-t-3xl sm:rounded-3xl bg-ink border border-edge p-6 sm:p-8 max-h-[92dvh] overflow-y-auto" onClick={(e) => e.stopPropagation()}>
            <p className="text-amber text-xs font-mono uppercase tracking-[0.2em]">Everything, for good · {price} once</p>
            <h3 className="font-display text-3xl mt-2 leading-tight">{offer.won === 'song' ? 'You learned the whole song. Keep going?' : offer.won === 'step' ? 'Nicely played. Want more songs?' : offer.title ? `Unlock “${offer.title}” and everything else` : 'Unlock everything, for good'}</h3>
            <ul className="text-sm space-y-2.5 mt-4">
              {[`${(library || []).filter((j) => j.premium).length} more songs taught step by step: carols, classics and party songs`,
                'Unlimited songs of your own turned into lessons: upload a file or record one',
                'Sheet music and MIDI for every song, to download and keep',
                'One payment. No subscription, nothing to cancel'].map((t) => (
                <li key={t} className="flex gap-2.5"><span className="text-emerald-600 font-bold">✓</span><span>{t}</span></li>
              ))}
            </ul>
            <button onClick={() => { track('checkout_click', { detail: 'library' }); buy(); }} disabled={payBusy || !me.payments}
              className="press w-full mt-6 rounded-full bg-amber text-white font-medium px-6 py-4 text-[17px] disabled:opacity-60">
              {payBusy ? 'One moment…' : `Unlock everything · ${price}`}
            </button>
            <p className="text-muted text-xs text-center mt-2">Secure payment by Stripe. The free lessons stay free.</p>
            {!offerWhy ? (
              <button onClick={() => (offer.won === 'step' ? setOffer(null) : setOfferWhy(true))} className="block mx-auto mt-4 text-muted text-sm underline underline-offset-4">{offer.won === 'step' ? 'Keep playing' : 'Not now'}</button>
            ) : (
              <div className="mt-5 pt-4 border-t border-edge">
                <p className="text-sm font-medium mb-3">No problem. What stopped you? One tap helps us improve.</p>
                <div className="flex flex-wrap gap-2">
                  {[['price', 'The price'], ['lessons_enough', 'The free lessons are enough'], ['want_other_songs', 'I want different songs'], ['just_looking', 'Just looking']].map(([id, label]) => (
                    <button key={id} onClick={() => { track('survey', { detail: id }); setOffer(null); setNotice('Thank you. The free lessons are yours to keep playing.'); }}
                      className="press rounded-full border border-edge px-4 py-2 text-sm hover:border-amber/50">{label}</button>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      )}

      <footer className="mt-16 pt-8 border-t border-edge/60 text-muted text-xs font-mono flex justify-between">
        <span>{BRAND}</span>
        <button onClick={() => setReporting((v) => !v)} className="underline underline-offset-4 hover:text-cream">Report a problem</button>
      </footer>
      {reporting && (
        <div className="mt-4 rounded-2xl border border-edge bg-panel p-4 max-w-xl" style={{ WebkitUserSelect: 'text', userSelect: 'text' }}>
          <p className="text-sm mb-2">What went wrong or was confusing? No name or email needed.</p>
          <textarea value={reportText} onChange={(e) => setReportText(e.target.value)} maxLength={600} rows={4}
            className="w-full rounded-xl border border-edge bg-ink p-3 text-sm" placeholder="For example: the keys made no sound on my phone" />
          <button disabled={reportText.trim().length < 3} onClick={() => { reportProblem(reportText.trim()); setReportText(''); setReporting(false); setNotice('Thank you. We read every report.'); window.scrollTo(0, 0); }}
            className="press mt-2 rounded-full bg-amber text-white font-medium px-5 py-2.5 text-sm disabled:opacity-50">Send</button>
        </div>
      )}
    </main>
  );
}

function BackIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round"><path d="M19 12H5M12 19l-7-7 7-7" /></svg>;
}