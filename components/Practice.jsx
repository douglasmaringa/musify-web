'use client';
import { useEffect, useMemo, useRef, useState } from 'react';
import FallingKeys from './FallingKeys';
import { getPiano, midiToName } from '../lib/piano';
import { track } from '../lib/api';

const SPLIT = 60;          // middle C divides the hands, as in the falling keys
const CHORD = 0.06;        // notes this close together are pressed as one step
const PART_BARS = 4;       // a part is four bars: short enough to learn in one go

// The song cut into short parts along its bar lines (or every eight seconds when there are none).
function partsFor(measures, duration) {
  const ms = (measures || []).filter((m) => m < duration - 0.2);
  const cuts = [];
  if (ms.length >= PART_BARS * 2) for (let i = 0; i < ms.length; i += PART_BARS) cuts.push(ms[i]);
  else for (let t = 0; t < duration; t += 8) cuts.push(t);
  if (!cuts.length || cuts[0] > 0.5) cuts.unshift(0);
  return cuts.map((a, i) => ({ a: Math.max(0, a - 0.05), b: i + 1 < cuts.length ? cuts[i + 1] - 0.05 : duration + 0.5 }));
}

/**
 * Practice: the song waits for you. Notes fall to the keyboard and stop there until the right key is pressed,
 * on the drawn keyboard or on a MIDI keyboard plugged into the computer. The hand you are not practising plays itself.
 * props: project (notes, measures, duration, name, jobId), notes (the notes to practise: full or easy)
 */
export default function Practice({ project, notes }) {
  const [hand, setHand] = useState('right');       // right | left | both
  const [speed, setSpeed] = useState(0.75);
  const [wait, setWait] = useState(true);
  const [part, setPart] = useState(0);
  const [running, setRunning] = useState(false);
  const [result, setResult] = useState(null);      // { right, wrong } when a part is finished
  const [stats, setStats] = useState({ right: 0, wrong: 0 });
  const [best, setBest] = useState({});            // part index -> best accuracy this session
  const [midiIn, setMidiIn] = useState(null);      // name of a connected MIDI keyboard
  const [ready, setReady] = useState(false);

  const parts = useMemo(() => partsFor(project.measures, project.duration || 1), [project.id]);
  const cur = parts[Math.min(part, parts.length - 1)];
  const mine = (n) => hand === 'both' || (hand === 'right' ? n.midi >= SPLIT : n.midi < SPLIT);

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
    const use = pn.filter(mine);
    let lo = 60, hi = 72;
    if (use.length) { lo = Math.min(...use.map((n) => n.midi)); hi = Math.max(...use.map((n) => n.midi)); }
    lo = Math.floor(lo / 12) * 12; hi = Math.ceil((hi + 1) / 12) * 12 - 1;
    while (hi - lo < 23) { if (hi < 96) hi += 12; else lo -= 12; }
    return { partNotes: pn, steps: st, range: [Math.max(21, lo), Math.min(108, hi)] };
  }, [notes, part, hand, project.id]);

  const timeRef = useRef(cur.a);
  const practiceRef = useRef({ expect: new Set(), flash: new Map() });
  const st = useRef({ step: 0, pressed: new Set(), played: new Set(), right: 0, wrong: 0, missed: false, last: 0, raf: 0 });
  const samplerRef = useRef(null);
  const live = useRef({});
  live.current = { speed, wait, steps, partNotes, cur, hand, running };

  function sound(midi, dur = 0.6, vel = 0.8) {
    const s = samplerRef.current;
    if (!s) return;
    try { s.triggerAttackRelease(midiToName(midi), Math.max(0.15, dur), undefined, vel); } catch {}
  }

  function reset() {
    cancelAnimationFrame(st.current.raf);
    st.current = { step: 0, pressed: new Set(), played: new Set(), right: 0, wrong: 0, missed: false, last: 0, raf: 0 };
    practiceRef.current.expect = new Set();
    timeRef.current = cur.a;
    setStats({ right: 0, wrong: 0 });
    setRunning(false);
  }
  useEffect(() => { reset(); setResult(null); }, [part, hand, notes]);
  useEffect(() => () => cancelAnimationFrame(st.current.raf), []);

  async function start() {
    setResult(null);
    if (!samplerRef.current) {
      try { samplerRef.current = (await getPiano()).sampler; } catch {}
    }
    setReady(true);
    reset();
    setRunning(true);
    track('practice_start', { part, hand });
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
    setResult({ right: s.right, wrong: s.wrong, acc });
    setBest((b) => ({ ...b, [part]: Math.max(b[part] || 0, acc) }));
    track('practice_done', { part, hand, acc });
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
      s.wrong += 1; s.step += 1; s.pressed = new Set();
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
      const isMine = L.hand === 'both' || (L.hand === 'right' ? n.midi >= SPLIT : n.midi < SPLIT);
      if (!isMine) sound(n.midi, n.duration / L.speed, (n.velocity || 0.7) * 0.6);
    }
    timeRef.current = t;
    if (!next && t >= L.cur.b - 0.05) { finish(); return; }
    if (t >= L.cur.b + 1) { finish(); return; }
    s.raf = requestAnimationFrame(frame);
  }

  function press(midi) {
    sound(midi);
    const s = st.current, L = live.current;
    if (!L.running) return;
    const next = L.steps[s.step];
    const near = next && (L.wait ? timeRef.current >= next.time - 0.3 : Math.abs(timeRef.current - next.time) < 0.35);
    if (next && near && next.keys.has(midi) && !s.pressed.has(midi)) {
      s.pressed.add(midi);
      practiceRef.current.flash.set(midi, { ok: true, at: performance.now() });
      if (s.pressed.size === next.keys.size) {
        if (!s.missed) s.right += 1; else s.wrong += 1;
        s.missed = false; s.step += 1; s.pressed = new Set();
        practiceRef.current.expect = new Set();
        setStats({ right: s.right, wrong: s.wrong });
      }
    } else {
      practiceRef.current.flash.set(midi, { ok: false, at: performance.now() });
      if (next && near) s.missed = true;
    }
  }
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
    <div className="rounded-2xl border border-edge bg-panel shadow-card p-3">
      <div className="flex flex-wrap items-center gap-2 pb-3">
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
          <button key={i} onClick={() => setPart(i)}
            className={`press shrink-0 rounded-xl border px-3 py-1.5 text-xs font-mono
              ${i === part ? 'bg-cream text-white border-cream' : (best[i] || 0) >= 80 ? 'border-emerald-500/60 text-emerald-600' : 'border-edge text-muted hover:text-cream'}`}>
            Part {i + 1}{best[i] != null ? ` · ${best[i]}%` : ''}
          </button>
        ))}
      </div>

      <div className="relative h-[58vh] min-h-[320px] max-h-[560px] w-full rounded-xl overflow-hidden bg-stage">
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
          <div className="absolute inset-x-0 top-0 bottom-[90px] flex items-center justify-center bg-black/45 backdrop-blur-[2px] px-5">
            <div className="text-center text-white max-w-sm">
              {result ? (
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
              ) : total === 0 ? (
                <p className="text-white/85 text-sm">This part has no notes for the {hand} hand. Pick another part or the other hand.</p>
              ) : (
                <>
                  <p className="font-display text-2xl">Part {part + 1} of {parts.length}</p>
                  <p className="text-white/80 text-sm mt-1">
                    {total} {total === 1 ? 'step' : 'steps'}. Press the glowing keys{midiIn ? ` on your ${midiIn}` : ' on the keyboard below'}.
                  </p>
                  <button onClick={start} className="press mt-4 rounded-full bg-amber px-7 py-3 font-medium">Start</button>
                </>
              )}
            </div>
          </div>
        )}
      </div>
      <p className="text-muted text-xs font-mono pt-3 text-center">
        {midiIn ? `Connected: ${midiIn}.` : 'Tap the keys on screen, press the space bar to play the glowing keys, or plug in a MIDI keyboard (Chrome or Edge).'}
        {' '}Learn one part at a time: 80% or better turns it green.
      </p>
    </div>
  );
}
