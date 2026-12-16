'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import FallingKeys, { KEY_H } from './FallingKeys';
import { getPiano, midiToName } from '../lib/piano';
import { track } from '../lib/api';

const SPLIT = 60;          // middle C divides the hands, as in the falling keys
const CHORD = 0.06;        // notes this close together are pressed as one step
const PART_BARS = 4;       // a part is four bars: short enough to learn in one go

// A lesson takes each part through four steps. A step is passed at 80% or better.
const GUIDE = [
  { id: 'listen', label: 'Listen', hand: 'none', speed: 1, tip: 'First, watch and listen to this part.' },
  { id: 'right', label: 'Right hand', hand: 'right', speed: 0.6, tip: 'Your turn: right hand only, slowly. The song waits for you.' },
  { id: 'left', label: 'Left hand', hand: 'left', speed: 0.6, tip: 'Now the left hand on its own. Take your time.' },
  { id: 'both', label: 'Together', hand: 'both', speed: 0.75, tip: 'Put both hands together.' },
];
const stars = (acc) => (acc >= 98 ? 3 : acc >= 90 ? 2 : acc >= 80 ? 1 : 0);

// The song cut into short parts along its bar lines (or every eight seconds when there are none).
function partsFor(measures, duration, notes) {
  const ms = (measures || []).filter((m) => m < duration - 0.2);
  const cuts = [];
  if (ms.length >= PART_BARS * 2) for (let i = 0; i < ms.length; i += PART_BARS) cuts.push(ms[i]);
  else for (let t = 0; t < duration; t += 8) cuts.push(t);
  if (!cuts.length) cuts.push(0);
  cuts[0] = 0;   // whatever comes before the first bar line belongs to the first part
  const all = cuts.map((a, i) => ({ a: Math.max(0, a - 0.05), b: i + 1 < cuts.length ? cuts[i + 1] - 0.05 : duration + 0.5 }));
  // a part with nothing to play (a long rest, a silent ending) is not a part of the lesson
  const full = all.filter((p) => (notes || []).some((n) => n.time >= p.a && n.time < p.b));
  return full.length ? full : all.slice(0, 1);
}

/**
 * Practice: the song waits for you. Notes fall to the keyboard and stop there until the right key is pressed,
 * on the drawn keyboard or on a MIDI keyboard plugged into the computer. The hand you are not practising plays itself.
 * props: project (notes, measures, duration, name, jobId), notes (the notes to practise: full or easy)
 */
export default function Practice({ project, notes }) {
  const [guided, setGuided] = useState(true);      // the lesson path, or free practice
  const [gstep, setGstep] = useState(0);
  const [prog, setProg] = useState({});            // "part:step" -> stars earned, kept on this device
  const [freeHand, setHand] = useState('right');   // right | left | both
  const [freeSpeed, setSpeed] = useState(0.75);
  const [freeWait, setWait] = useState(true);
  const g = guided ? GUIDE[gstep] : null;
  const hand = g ? g.hand : freeHand;
  const speed = g ? g.speed : freeSpeed;
  const wait = g ? true : freeWait;
  const progKey = `lesson.${project.jobId || project.id}`;
  useEffect(() => {
    try {
      const saved = JSON.parse(localStorage.getItem(progKey) || '{}');
      setProg(saved);
      // pick up where the learner left off
      const ps = partsFor(project.measures, project.duration || 1, project.notes);
      for (let p = 0; p < ps.length; p++) for (let k = 0; k < GUIDE.length; k++) {
        if (saved[`${p}:${GUIDE[k].id}`] == null) { setPart(p); setGstep(k); return; }
      }
    } catch {}
  }, [project.id]);
  const [part, setPart] = useState(0);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);      // { right, wrong } when a part is finished
  const [stats, setStats] = useState({ right: 0, wrong: 0 });
  const [best, setBest] = useState({});            // part index -> best accuracy this session
  const [midiIn, setMidiIn] = useState(null);      // name of a connected MIDI keyboard
  const [ready, setReady] = useState(false);

  const parts = useMemo(() => partsFor(project.measures, project.duration || 1, project.notes), [project.id]);
  const cur = parts[Math.min(part, parts.length - 1)];
  const mine = (n) => hand === 'both' || (hand === 'right' ? n.midi >= SPLIT : hand === 'left' ? n.midi < SPLIT : false);

  // The steps of this part: each is the set of keys to press together.
  const { partNotes, steps, range } = useMemo(() => {
    const pn = notes.filter((n) => n.time >= cur.a && n.time < cur.b);
    const st = [];
    for (const n of pn) {
      if (!mine(n)) continue;
      const last = st[st.length - 1];
      if (last && n.time - last.time < CHORD) last.keys.add(n.midi);
      else st.push({ time: n.time, keys: new Set([n.midi]) });
    }
    // Keys as large as the part allows: two octaves or more around the notes being practised.
    const use = hand === 'none' ? pn : pn.filter(mine);
    let lo = 60, hi = 72;
    if (use.length) { lo = Math.min(...use.map((n) => n.midi)); hi = Math.max(...use.map((n) => n.midi)); }
    lo = Math.floor(lo / 12) * 12; hi = Math.ceil((hi + 1) / 12) * 12 - 1;
    // On a phone one octave of wide keys beats two of narrow ones.
    const span = typeof window !== 'undefined' && window.innerWidth < 640 ? 11 : 23;
    while (hi - lo < span) { if (hi < 96) hi += 12; else lo -= 12; }
    return { partNotes: pn, steps: st, range: [Math.max(21, lo), Math.min(108, hi)] };
  }, [notes, part, hand, project.id]);
  const handNotes = (h) => notes.some((n) => n.time >= cur.a && n.time < cur.b && (h === 'right' ? n.midi >= SPLIT : n.midi < SPLIT));

  const timeRef = useRef(cur.a);
  const practiceRef = useRef({ expect: new Set(), flash: new Map() });
  const st = useRef({ step: 0, pressed: new Set(), played: new Set(), right: 0, wrong: 0, missed: false, last: 0, raf: 0 });
  const samplerRef = useRef(null);
  const live = useRef({});
  live.current = { speed, wait, steps, partNotes, cur, hand, running, g, part, progKey };

  // Phones only let sound start from inside a touch. The sound engine is fetched as the lesson opens, so that the
  // very first tap can switch it on there and then; "playback" also keeps an iPhone on its main speaker and
  // sounding with the mute switch on.
  const toneRef = useRef(null);
  const loadingRef = useRef(false);
  useEffect(() => {
    let off = false;
    import('tone').then((T) => { if (!off) toneRef.current = T; }).catch(() => {});
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    return () => { off = true; };
  }, []);
  function unlock() {
    const T = toneRef.current;
    try { if (T && T.getContext().state !== 'running') T.start(); } catch {}
    if (!samplerRef.current && !loadingRef.current) {
      loadingRef.current = true;
      getPiano().then(({ sampler }) => { samplerRef.current = sampler; }).catch(() => { loadingRef.current = false; });
    }
  }

  function sound(midi, dur = 0.6, vel = 0.8) {
    const s = samplerRef.current;
    if (!s) return;
    try { s.triggerAttackRelease(midiToName(midi), Math.max(0.15, dur), undefined, vel); } catch {}
  }

  function reset() {
    cancelAnimationFrame(st.current.raf);
    st.current = { step: 0, pressed: new Set(), played: new Set(), right: 0, wrong: 0, missed: false, last: 0, raf: 0, slips: {} };
    practiceRef.current.expect = new Set();
    timeRef.current = cur.a;
    setStats({ right: 0, wrong: 0 });
    setRunning(false);
  }
  useEffect(() => { reset(); setResult(null); }, [part, hand, notes, guided, gstep]);
  useEffect(() => () => cancelAnimationFrame(st.current.raf), []);

  async function start() {
    unlock();
    setResult(null);
    if (!samplerRef.current) {
      try { samplerRef.current = (await getPiano()).sampler; } catch {}
    }
    setReady(true);
    reset();
    setRunning(true);
    track('practice_start');
    st.current.last = performance.now();
    st.current.raf = requestAnimationFrame(frame);
  }

  function finish() {
    const s = st.current;
    cancelAnimationFrame(s.raf);
    practiceRef.current.expect = new Set();
    setRunning(false);
    const total = s.right + s.wrong;
    const acc = total ? Math.round((s.right / total) * 100) : 100;
    const L = live.current;
    // What a teacher would say next: the notes that went wrong most, by name.
    const slips = Object.entries(s.slips || {}).sort((a, b) => b[1] - a[1]).slice(0, 3).map(([k]) => midiToName(Number(k)).replace(/\d/, ''));
    setResult({ right: s.right, wrong: s.wrong, acc, listen: L.hand === 'none', slips });
    if (L.g) {
      if (acc >= 80) {
        setProg((old) => {
          const key = `${L.part}:${L.g.id}`;
          const next = { ...old, [key]: Math.max(old[key] || 0, L.hand === 'none' ? 3 : stars(acc)) };
          try { localStorage.setItem(L.progKey, JSON.stringify(next)); } catch {}
          return next;
        });
      }
    } else setBest((b) => ({ ...b, [L.part]: Math.max(b[L.part] || 0, acc) }));
    track('practice_done');
    // The first step played well is the first real win: the moment to show what else there is.
    if (L.g && L.hand !== 'none' && acc >= 80) window.dispatchEvent(new CustomEvent('playnotos:won', { detail: 'step' }));
  }

  function frame(nowMs) {
    const s = st.current, L = live.current;
    const dt = Math.min(0.1, (nowMs - s.last) / 1000);
    s.last = nowMs;
    let t = timeRef.current + dt * L.speed;
    const next = L.steps[s.step];
    if (L.wait && next && t >= next.time) {
      t = next.time;                       // hold here until the keys are pressed
      practiceRef.current.expect = new Set([...next.keys].filter((k) => !s.pressed.has(k)));
    } else if (!L.wait && next && t > next.time + 0.35) {
      // not waiting: a step that went by unplayed counts as missed
      s.wrong += 1; for (const k of next.keys) (s.slips = s.slips || {})[k] = (s.slips[k] || 0) + 1; s.step += 1; s.pressed = new Set();
      setStats({ right: s.right, wrong: s.wrong });
      practiceRef.current.expect = new Set();
    } else if (!L.wait && next && t >= next.time - 0.25) {
      practiceRef.current.expect = new Set([...next.keys].filter((k) => !s.pressed.has(k)));
    }
    // the other hand, and everything in "watch" order, plays itself as it reaches the keyboard
    for (const n of L.partNotes) {
      if (n.time > t) break;
      if (s.played.has(n)) continue;
      s.played.add(n);
      const isMine = L.hand === 'both' || (L.hand === 'right' ? n.midi >= SPLIT : L.hand === 'left' ? n.midi < SPLIT : false);
      if (!isMine) sound(n.midi, n.duration / L.speed, (n.velocity || 0.7) * (L.hand === 'none' ? 1 : 0.6));
    }
    timeRef.current = t;
    if (!next && t >= L.cur.b - 0.05) { finish(); return; }
    if (t >= L.cur.b + 1) { finish(); return; }
    s.raf = requestAnimationFrame(frame);
  }

  function press(midi) {
    unlock();
    sound(midi);
    const s = st.current, L = live.current;
    if (!L.running) return;
    const next = L.steps[s.step];
    const near = next && (L.wait ? timeRef.current >= next.time - 0.3 : Math.abs(timeRef.current - next.time) < 0.35);
    if (next && near && next.keys.has(midi) && !s.pressed.has(midi)) {
      s.pressed.add(midi);
      practiceRef.current.flash.set(midi, { ok: true, at: performance.now() });
      if (s.pressed.size === next.keys.size) {
        if (!s.missed) s.right += 1; else { s.wrong += 1; for (const k of next.keys) s.slips[k] = (s.slips[k] || 0) + 1; }
        s.missed = false; s.step += 1; s.pressed = new Set();
        practiceRef.current.expect = new Set();
        setStats({ right: s.right, wrong: s.wrong });
      }
    } else {
      practiceRef.current.flash.set(midi, { ok: false, at: performance.now() });
      if (next && near) s.missed = true;
    }
  }
  // The next step of the lesson: steps whose hand has nothing to play in this part are passed over.
  function advance() {
    let p = part, k = gstep;
    for (;;) {
      k += 1;
      if (k >= GUIDE.length) { k = 0; p += 1; }
      if (p >= parts.length) {
        setResult({ finished: true }); track('lesson_finished');
        window.dispatchEvent(new CustomEvent('playnotos:won', { detail: 'song' }));
        return;
      }
      const h = GUIDE[k].hand;
      const a = parts[p].a, b = parts[p].b;
      const has = (hh) => notes.some((n) => n.time >= a && n.time < b && (hh === 'right' ? n.midi >= SPLIT : n.midi < SPLIT));
      if (h === 'none' || (h === 'both' ? has('right') && has('left') : has(h))) break;
    }
    setResult(null); setPart(p); setGstep(k);
  }
  const doneCount = Object.keys(prog).length;
  const allCount = parts.length * GUIDE.length;

  const pressRef = useRef(press);
  pressRef.current = press;

  // On a computer without a piano: the space bar plays whatever keys are glowing, so the rhythm can still be practised.
  useEffect(() => {
    const onDown = (e) => {
      if (e.code !== 'Space' || e.repeat || /INPUT|TEXTAREA|SELECT/.test(e.target.tagName)) return;
      e.preventDefault(); e.stopPropagation();
      for (const k of [...practiceRef.current.expect]) pressRef.current(k);
    };
    window.addEventListener('keydown', onDown, true);
    return () => window.removeEventListener('keydown', onDown, true);
  }, []);

  // A MIDI keyboard plugged into the computer plays the lesson directly (Chrome and Edge).
  useEffect(() => {
    if (typeof navigator === 'undefined' || !navigator.requestMIDIAccess) return;
    let access = null, off = false;
    const onMsg = (e) => { const [cmd, note, vel] = e.data; if ((cmd & 0xf0) === 0x90 && vel > 0) pressRef.current(note); };
    const hook = () => {
      let name = null;
      for (const input of access.inputs.values()) { input.onmidimessage = onMsg; name = name || input.name || 'MIDI keyboard'; }
      if (!off) setMidiIn(name);
    };
    navigator.requestMIDIAccess().then((a) => { access = a; hook(); a.onstatechange = hook; }).catch(() => {});
    return () => { off = true; if (access) for (const input of access.inputs.values()) input.onmidimessage = null; };
  }, []);

  const total = steps.length;
  const done = Math.min(total, st.current.step);
  const Pill = ({ on, onClick, children, title }) => (
    <button onClick={onClick} title={title}
      className={`press px-3.5 py-2 rounded-full text-sm font-medium whitespace-nowrap ${on ? 'bg-amber text-white' : 'text-muted hover:text-cream'}`}>
      {children}
    </button>
  );

  return (
    <div className="rounded-2xl border border-edge bg-panel shadow-card p-2 sm:p-3 select-none" onTouchEnd={unlock} onClick={unlock} style={{ WebkitTouchCallout: 'none', WebkitUserSelect: 'none' }}>
      <div className="flex flex-wrap items-center justify-between gap-2 pb-3">
        <div className="flex p-1 rounded-full bg-ink border border-edge">
          <Pill on={guided} onClick={() => setGuided(true)}>Lesson</Pill>
          <Pill on={!guided} onClick={() => setGuided(false)}>Free practice</Pill>
        </div>
        {guided && (
          <div className="flex items-center gap-2 min-w-[140px] flex-1 max-w-xs">
            <div className="h-2 flex-1 rounded-full bg-ink overflow-hidden"><div className="h-full rounded-full bg-emerald-500 transition-all" style={{ width: `${allCount ? Math.min(100, (doneCount / allCount) * 100) : 0}%` }} /></div>
            <span className="font-mono text-xs text-muted">{allCount ? Math.min(100, Math.round((doneCount / allCount) * 100)) : 0}% learned</span>
          </div>
        )}
      </div>

      {guided && (
        <div className="pb-3">
          <div className="grid grid-cols-4 gap-1.5">
            {GUIDE.map((st0, k) => {
              const got = prog[`${part}:${st0.id}`];
              return (
                <button key={st0.id} onClick={() => setGstep(k)}
                  className={`press rounded-xl border px-1.5 py-1.5 sm:py-2 text-center ${k === gstep ? 'bg-amber text-white border-amber' : got != null ? 'border-emerald-500/60 text-emerald-600' : 'border-edge text-muted'}`}>
                  <span className="hidden sm:block text-[11px] font-mono opacity-80">Step {k + 1}</span>
                  <span className="block text-sm font-medium leading-tight">{st0.label}</span>
                  <span className={`block text-xs sm:h-4 ${got != null ? '' : 'hidden sm:block'}`}>{got != null ? (st0.hand === 'none' ? '✓' : '★'.repeat(got) || '✓') : ''}</span>
                </button>
              );
            })}
          </div>
          <p className="text-[13px] sm:text-sm mt-2 leading-snug">{g.tip}</p>
        </div>
      )}

      <div className={`flex flex-wrap items-center gap-2 pb-3 ${guided ? 'hidden' : ''}`}>
        <div className="flex p-1 rounded-full bg-ink border border-edge">
          {[['right', 'Right hand'], ['left', 'Left hand'], ['both', 'Both']].map(([id, label]) => (
            <Pill key={id} on={hand === id} onClick={() => setHand(id)}>{label}</Pill>
          ))}
        </div>
        <div className="flex p-1 rounded-full bg-ink border border-edge">
          {[[0.5, 'Slow'], [0.75, 'Medium'], [1, 'Full speed']].map(([v, label]) => (
            <Pill key={v} on={speed === v} onClick={() => setSpeed(v)}>{label}</Pill>
          ))}
        </div>
        <div className="flex p-1 rounded-full bg-ink border border-edge">
          <Pill on={wait} onClick={() => setWait(true)} title="The song stops at each note until you press it">Wait for me</Pill>
          <Pill on={!wait} onClick={() => setWait(false)} title="The song keeps going: play in time">Keep time</Pill>
        </div>
      </div>

      <div className="flex gap-1.5 overflow-x-auto pb-3">
        {parts.map((p, i) => (
          <button key={i} onClick={() => { setPart(i); if (guided) setGstep(0); }}
            className={`press shrink-0 rounded-xl border px-3 py-1.5 text-xs font-mono
              ${i === part ? 'bg-cream text-white border-cream' : (guided ? GUIDE.every((x) => prog[`${i}:${x.id}`] != null) : (best[i] || 0) >= 80) ? 'border-emerald-500/60 text-emerald-600' : 'border-edge text-muted hover:text-cream'}`}>
            Part {i + 1}{guided ? (GUIDE.every((x) => prog[`${i}:${x.id}`] != null) ? ' ✓' : '') : best[i] != null ? ` · ${best[i]}%` : ''}
          </button>
        ))}
      </div>

      <div className="relative h-[60dvh] sm:h-[58vh] min-h-[320px] max-h-[640px] sm:max-h-[560px] w-full rounded-xl overflow-hidden bg-stage">
        <FallingKeys notes={partNotes} timeRef={timeRef} playing={running} labels range={range}
          hands={{ left: true, right: true }} onKey={press} practiceRef={practiceRef} />
        {running && (
          <div className="absolute top-3 left-3 right-3 flex items-center gap-3 pointer-events-none select-none">
            <div className="h-1.5 flex-1 rounded-full bg-white/15 overflow-hidden">
              <div className="h-full rounded-full bg-amber transition-all" style={{ width: `${total ? (done / total) * 100 : 0}%` }} />
            </div>
            <span className="font-mono text-xs text-white/80">{stats.right} right · {stats.wrong} missed</span>
          </div>
        )}
        {!running && (
          <div className="absolute inset-x-0 top-0 flex items-center justify-center bg-black/45 backdrop-blur-[2px] px-5" style={{ bottom: KEY_H }}>
            <div className="text-center text-white max-w-sm">
              {result && result.finished ? (
                <>
                  <p className="font-display text-3xl">You learned the whole song</p>
                  <p className="text-white/80 text-sm mt-2">Every part, both hands. Keep going while it is fresh: pick your next song.</p>
                  <div className="flex flex-wrap justify-center gap-2 mt-4">
                    <button onClick={() => window.dispatchEvent(new CustomEvent('playnotos:next', { detail: 'songs' }))} className="press rounded-full bg-amber px-6 py-2.5 text-sm font-medium">More songs</button>
                    <button onClick={() => window.dispatchEvent(new CustomEvent('playnotos:next', { detail: 'own' }))} className="press rounded-full border border-white/40 px-5 py-2.5 text-sm font-medium">Learn a song I love</button>
                    <button onClick={() => { setGuided(false); setResult(null); }} className="press rounded-full border border-white/40 px-5 py-2.5 text-sm font-medium">Free practice</button>
                  </div>
                </>
              ) : result && guided ? (
                <>
                  <p className="font-display text-4xl">{result.listen ? 'Got it?' : result.acc >= 80 ? ('★'.repeat(stars(result.acc)) + '☆'.repeat(3 - stars(result.acc))) : `${result.acc}%`}</p>
                  <p className="text-white/80 text-sm mt-1">
                    {result.listen ? 'Listen again, or try it yourself.' : result.acc >= 80
                      ? `${result.acc}%. ${result.acc >= 98 ? 'Perfect.' : 'Well played.'} On to the next step.`
                      : `${result.right} right, ${result.wrong} missed. You need 80% to move on: go again, slowly.`}
                  </p>
                  {!result.listen && result.slips && result.slips.length > 0 && (
                    <p className="text-white/90 text-sm mt-2">
                      Watch {result.slips.length === 1 ? 'this note' : 'these notes'}: <b>{result.slips.join(', ')}</b>. {result.acc >= 80 ? 'Play it once more to make it clean, or move on.' : 'Look for where they sit on the keyboard before you start.'}
                    </p>
                  )}
                  {!result.listen && result.acc >= 80 && gstep + 1 >= GUIDE.length && (
                    <p className="text-white/90 text-sm mt-2">
                      That part is yours. <button onClick={() => window.dispatchEvent(new CustomEvent('playnotos:next', { detail: 'own' }))} className="underline underline-offset-4 font-medium">Want to learn a song you love next?</button>
                    </p>
                  )}
                  {!result.listen && result.acc >= 98 && <p className="text-white/90 text-sm mt-2">Every note first time. Your {hand === 'both' ? 'hands are working together' : `${hand} hand knows this part`}.</p>}
                  <div className="flex flex-wrap justify-center gap-2 mt-4">
                    <button onClick={start} className="press rounded-full border border-white/40 px-5 py-2.5 text-sm font-medium">{result.listen ? 'Listen again' : 'Again'}</button>
                    {(result.listen || result.acc >= 80) && (
                      <button onClick={advance} className="press rounded-full bg-amber px-5 py-2.5 text-sm font-medium">
                        {gstep + 1 < GUIDE.length ? `Next: ${GUIDE[gstep + 1].label}` : part + 1 < parts.length ? `Next: Part ${part + 2}` : 'Finish'}
                      </button>
                    )}
                  </div>
                </>
              ) : result ? (
                <>
                  <p className="font-display text-4xl">{result.acc}%</p>
                  <p className="text-white/80 text-sm mt-1">
                    {result.acc >= 80 ? 'Well played. This part is yours.' : 'Good start. Slow it down and go again.'}
                    {' '}{result.right} right, {result.wrong} missed.
                  </p>
                  <div className="flex flex-wrap justify-center gap-2 mt-4">
                    <button onClick={start} className="press rounded-full border border-white/40 px-5 py-2.5 text-sm font-medium">Again</button>
                    {part + 1 < parts.length && (
                      <button onClick={() => setPart(part + 1)} className="press rounded-full bg-amber px-5 py-2.5 text-sm font-medium">Next part</button>
                    )}
                  </div>
                </>
              ) : total === 0 && hand !== 'none' ? (
                <>
                  <p className="text-white/85 text-sm">This part has nothing for {hand === 'both' ? 'one of the hands' : `the ${hand} hand`}.</p>
                  {guided && <button onClick={advance} className="press mt-4 rounded-full bg-amber px-6 py-2.5 text-sm font-medium">Skip this step</button>}
                </>
              ) : (
                <>
                  <p className="font-display text-2xl">{guided ? `Part ${part + 1} · ${g.label}` : `Part ${part + 1} of ${parts.length}`}</p>
                  <p className="text-white/80 text-sm mt-1">
                    {hand === 'none' ? 'Watch the notes fall and listen.' : `${total} ${total === 1 ? 'note' : 'notes'} to play. Press the glowing keys${midiIn ? ` on your ${midiIn}` : ' on the keyboard below'}.`}
                  </p>
                  <button onClick={start} className="press mt-4 rounded-full bg-amber px-7 py-3 font-medium">{hand === 'none' ? 'Play it for me' : 'Start'}</button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
      <p className="text-muted text-xs font-mono pt-3 text-center">
        {midiIn ? `Connected: ${midiIn}.` : KEY_H > 90 ? 'Tap the glowing keys.' : 'Tap the keys on screen, press the space bar to play the glowing keys, or plug in a MIDI keyboard (Chrome or Edge).'}
        {' '}Each part: listen, right hand, left hand, then together.
      </p>
    </div>
  );
}
