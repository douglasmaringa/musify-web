'use client';
import { useEffect, useRef } from 'react';

const MIN_MIDI = 21;   // A0
const MAX_MIDI = 108;  // C8
const LOOKAHEAD = 3.0; // seconds of notes visible above the keyboard
// Keyboard height in px: taller where fingers, not a mouse, do the playing.
export const KEY_H = typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(pointer: coarse)').matches ? 150 : 90;
const SPLIT = 60;      // middle C: below = left hand (blue), above = right hand (green)

const WHITE = new Set([0, 2, 4, 5, 7, 9, 11]);
const isWhite = (m) => WHITE.has(((m % 12) + 12) % 12);
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];

// The part of the keyboard a song uses, widened to whole octaves (at least three), so keys are as big as possible.
function rangeFor(notes) {
  if (!notes || !notes.length) return [MIN_MIDI, MAX_MIDI];
  let lo = 127, hi = 0;
  for (const n of notes) { if (n.midi < lo) lo = n.midi; if (n.midi > hi) hi = n.midi; }
  lo = Math.floor((lo - 1) / 12) * 12; hi = Math.ceil((hi + 2) / 12) * 12 - 1;
  while (hi - lo < 35) { if (lo > 24) lo -= 12; if (hi - lo < 35 && hi < 107) hi += 12; if (lo <= 24 && hi >= 107) break; }
  return [Math.max(MIN_MIDI, lo), Math.min(MAX_MIDI, hi)];
}

function buildKeyMap(width, MIN_MIDI, MAX_MIDI) {
  const whites = [];
  for (let m = MIN_MIDI; m <= MAX_MIDI; m++) if (isWhite(m)) whites.push(m);
  const ww = width / whites.length;
  const map = new Map();
  let i = 0;
  for (let m = MIN_MIDI; m <= MAX_MIDI; m++) {
    if (isWhite(m)) { map.set(m, { x: i * ww, w: ww, white: true }); i++; }
  }
  for (let m = MIN_MIDI; m <= MAX_MIDI; m++) {
    if (!isWhite(m)) {
      const b = map.get(m - 1);
      if (b) map.set(m, { x: b.x + ww * 0.66, w: ww * 0.62, white: false });
    }
  }
  return { map, ww, lo: MIN_MIDI, hi: MAX_MIDI };
}

// first index whose time >= t
function lowerBound(arr, t) {
  let lo = 0, hi = arr.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (arr[mid].time < t) lo = mid + 1; else hi = mid;
  }
  return lo;
}

function colorFor(midi, alpha, light) {
  const hue = midi >= SPLIT ? 150 : 205;
  const sat = midi >= SPLIT ? 62 : 68;
  return `hsla(${hue}, ${sat}%, ${light}%, ${alpha})`;
}

function roundRect(ctx, x, y, w, h, r) {
  const rr = Math.min(r, w / 2, Math.max(0, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + rr, y);
  ctx.arcTo(x + w, y, x + w, y + h, rr);
  ctx.arcTo(x + w, y + h, x, y + h, rr);
  ctx.arcTo(x, y + h, x, y, rr);
  ctx.arcTo(x, y, x + w, y, rr);
  ctx.closePath();
}

/**
 * props:
 *   notes    [{midi, time, duration, velocity}] sorted by time
 *   timeRef  ref whose .current is the live transport time in seconds
 *   playing  bool (only used to decide whether to skip redraws)
 *   hands    { left, right } which hands to show (default both)
 *   labels   bool: write the note name on each falling note
 *   onKey    (midi) => void: a key on the drawn keyboard was pressed (practice mode)
 *   practiceRef  ref to { expect: Set<midi>, flash: Map<midi, {ok, at}>, ver } drawn on the keyboard
 */
export default function FallingKeys({ notes, timeRef, playing, hands, labels, range, onKey, practiceRef }) {
  const onKeyRef = useRef(onKey);
  onKeyRef.current = onKey;
  const canvasRef = useRef(null);
  const rafRef = useRef(0);
  const kbRef = useRef(null);      // offscreen prerendered keyboard
  const keyMapRef = useRef(null);
  const lastTRef = useRef(-1);
  const sizeRef = useRef({ w: 0, h: 0 });
  const optsRef = useRef({ hands, labels });
  const sparksRef = useRef([]);
  const prevTRef = useRef(0);
  optsRef.current = { hands, labels };

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d', { alpha: false });
    const dpr = Math.min(window.devicePixelRatio || 1, 2);

    const [lo0, hi0] = range || rangeFor(notes);
    sizeRef.current = { w: 0, h: 0 };   // a new song or range: lay the keyboard out again
    const maxDur = notes && notes.length
      ? notes.reduce((m, n) => (n.duration > m ? n.duration : m), 0)
      : 1;

    function prerenderKeyboard(w, h) {
      const off = document.createElement('canvas');
      off.width = w * dpr;
      off.height = KEY_H * dpr;
      const c = off.getContext('2d');
      c.setTransform(dpr, 0, 0, dpr, 0, 0);
      const { map } = keyMapRef.current;

      c.fillStyle = '#0b0b10';
      c.fillRect(0, 0, w, KEY_H);

      // white keys
      for (const [, k] of map) {
        if (!k.white) continue;
        c.fillStyle = '#efe9dd';
        c.fillRect(k.x, 0, k.w - 1, KEY_H);
        c.strokeStyle = 'rgba(0,0,0,0.25)';
        c.lineWidth = 1;
        c.strokeRect(k.x + 0.5, 0.5, k.w - 2, KEY_H - 1);
      }
      // black keys on top
      for (const [, k] of map) {
        if (k.white) continue;
        const g = c.createLinearGradient(0, 0, 0, KEY_H * 0.62);
        g.addColorStop(0, '#2a2a35');
        g.addColorStop(1, '#0d0d13');
        c.fillStyle = g;
        c.fillRect(k.x, 0, k.w, KEY_H * 0.62);
      }
      // strike line
      c.fillStyle = 'rgba(245,177,76,0.85)';
      c.fillRect(0, 0, w, 2);
      kbRef.current = off;
    }

    function resize() {
      const w = canvas.clientWidth;
      const h = canvas.clientHeight;
      if (!w || !h) return false;
      if (sizeRef.current.w === w && sizeRef.current.h === h) return true;
      canvas.width = w * dpr;
      canvas.height = h * dpr;
      sizeRef.current = { w, h };
      keyMapRef.current = buildKeyMap(w, lo0, hi0);
      prerenderKeyboard(w, h);
      lastTRef.current = -1; // force redraw
      return true;
    }

    function draw(now) {
      const { w, h } = sizeRef.current;
      const { map } = keyMapRef.current;
      const kbTop = h - KEY_H;
      const pxPerSec = kbTop / LOOKAHEAD;

      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);

      // backdrop
      ctx.fillStyle = '#0b0b10';
      ctx.fillRect(0, 0, w, kbTop);

      // faint octave guides behind the notes
      ctx.strokeStyle = 'rgba(255,255,255,0.05)';
      ctx.lineWidth = 1;
      for (let m = lo0; m <= hi0; m++) {
        if (m % 12 !== 0) continue;
        const k = map.get(m);
        if (!k) continue;
        ctx.beginPath();
        ctx.moveTo(k.x + 0.5, 0);
        ctx.lineTo(k.x + 0.5, kbTop);
        ctx.stroke();
      }

      // ---- visible notes only (culled) ----
      const { hands: hs, labels: showLabels } = optsRef.current;
      const showL = hs ? hs.left : true, showR = hs ? hs.right : true;
      const prev = prevTRef.current;
      const stepped = now > prev && now - prev < 0.25;   // normal playback, not a seek
      const sparks = sparksRef.current;
      const active = new Map(); // midi -> velocity, for key highlight
      const strikes = [];
      let i = lowerBound(notes, now - maxDur);
      const horizon = now + LOOKAHEAD;

      for (; i < notes.length; i++) {
        const n = notes[i];
        if (n.time > horizon) break;

        const k = map.get(n.midi);
        if (!k) continue;
        if (n.midi >= SPLIT ? showR === false : showL === false) continue;

        const yBottom = kbTop - (n.time - now) * pxPerSec;
        const height = Math.max(4, n.duration * pxPerSec);
        const yTop = yBottom - height;
        if (yBottom <= 0) continue;          // fully above the view
        if (yTop >= kbTop) continue;         // fully past the keyboard

        const isOn = n.time <= now && now <= n.time + n.duration;
        if (isOn) active.set(n.midi, n.velocity || 0.7);
        if (Math.abs(n.time - now) < 0.09) strikes.push(k);
        if (stepped && n.time > prev && n.time <= now && sparks.length < 240) {
          const hue = n.midi >= SPLIT ? 150 : 205;
          for (let q = 0; q < 5; q++) {
            sparks.push({ x: k.x + k.w / 2, y: kbTop, vx: (Math.random() - 0.5) * 90, vy: -60 - Math.random() * 110, born: now, hue });
          }
        }

        const light = 46 + (n.velocity || 0.6) * 16;
        const clippedTop = Math.max(yTop, -20);
        const clippedH = Math.min(yBottom, kbTop) - clippedTop;
        if (clippedH <= 0) continue;

        const inset = k.white ? 1.5 : 0.5;
        ctx.shadowBlur = isOn ? 16 : 0;
        ctx.shadowColor = colorFor(n.midi, 0.8, light);
        ctx.fillStyle = colorFor(n.midi, isOn ? 1 : 0.88, light);
        roundRect(ctx, k.x + inset, clippedTop, k.w - inset * 2, clippedH, 3);
        ctx.fill();

        // top highlight so long notes don't read as flat slabs
        ctx.shadowBlur = 0;
        if (clippedH > 8 && yTop > -20) {
          ctx.fillStyle = colorFor(n.midi, 0.55, light + 22);
          roundRect(ctx, k.x + inset, clippedTop, k.w - inset * 2, 3, 2);
          ctx.fill();
        }
      }
      ctx.shadowBlur = 0;

      // note names, on notes wide and tall enough to hold them
      if (showLabels) {
        ctx.font = '600 10px "Hanken Grotesk", system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillStyle = 'rgba(8,12,16,0.85)';
        for (let j = lowerBound(notes, now - maxDur); j < notes.length; j++) {
          const n = notes[j];
          if (n.time > horizon) break;
          const k = map.get(n.midi);
          if (!k || k.w < 11) continue;
          if (n.midi >= SPLIT ? showR === false : showL === false) continue;
          const yb = kbTop - (n.time - now) * pxPerSec;
          const hgt = Math.max(4, n.duration * pxPerSec);
          if (hgt < 16 || yb < 14 || yb - 5 > kbTop) continue;
          ctx.fillText(NAMES[n.midi % 12], k.x + k.w / 2, Math.min(yb, kbTop) - 5);
        }
      }

      // sparks thrown up where notes land
      for (let q = sparks.length - 1; q >= 0; q--) {
        const sp = sparks[q];
        const age = now - sp.born;
        if (age < 0 || age > 0.45) { sparks.splice(q, 1); continue; }
        const a = 1 - age / 0.45;
        ctx.fillStyle = `hsla(${sp.hue}, 80%, 72%, ${a})`;
        ctx.fillRect(sp.x + sp.vx * age, sp.y + sp.vy * age + 160 * age * age, 2.2, 2.2);
      }
      prevTRef.current = now;

      // ---- keyboard ----
      ctx.drawImage(kbRef.current, 0, kbTop, w, KEY_H);

      // pressed keys
      for (const [midi, vel] of active) {
        const k = map.get(midi);
        if (!k) continue;
        const light = 48 + vel * 14;
        if (k.white) {
          ctx.fillStyle = colorFor(midi, 0.72, light);
          ctx.fillRect(k.x, kbTop, k.w - 1, KEY_H);
        } else {
          ctx.fillStyle = colorFor(midi, 0.92, light - 8);
          ctx.fillRect(k.x, kbTop, k.w, KEY_H * 0.62);
        }
      }

      // practice: the keys being waited for pulse, and each press flashes right or wrong
      const pr = practiceRef && practiceRef.current;
      if (pr) {
        const pulse = 0.55 + 0.35 * Math.sin(performance.now() / 160);
        for (const midi of pr.expect || []) {
          const k = map.get(midi);
          if (!k) continue;
          ctx.fillStyle = `rgba(245,177,76,${pulse})`;
          if (k.white) ctx.fillRect(k.x, kbTop, k.w - 1, KEY_H); else ctx.fillRect(k.x, kbTop, k.w, KEY_H * 0.62);
          ctx.fillStyle = k.white ? '#1a1410' : '#fff';
          ctx.font = '700 11px "Hanken Grotesk", system-ui, sans-serif';
          ctx.textAlign = 'center';
          if (k.w >= 12) ctx.fillText(NAMES[midi % 12], k.x + k.w / 2, kbTop + (k.white ? KEY_H - 10 : KEY_H * 0.62 - 8));
        }
        const t = performance.now();
        for (const [midi, f] of pr.flash || []) {
          const age = (t - f.at) / 380;
          if (age > 1) { pr.flash.delete(midi); continue; }
          const k = map.get(midi);
          if (!k) continue;
          ctx.fillStyle = f.ok ? `rgba(60,200,120,${0.85 * (1 - age)})` : `rgba(230,70,70,${0.85 * (1 - age)})`;
          if (k.white) ctx.fillRect(k.x, kbTop, k.w - 1, KEY_H); else ctx.fillRect(k.x, kbTop, k.w, KEY_H * 0.62);
        }
      }

      // strike flashes
      for (const k of strikes) {
        const cx = k.x + k.w / 2;
        const g = ctx.createRadialGradient(cx, kbTop, 0, cx, kbTop, 26);
        g.addColorStop(0, 'rgba(255,255,255,0.5)');
        g.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = g;
        ctx.fillRect(cx - 26, kbTop - 26, 52, 52);
      }
    }

    function loop() {
      rafRef.current = requestAnimationFrame(loop);
      if (!resize()) return;
      if (!notes || notes.length === 0) return;

      const now = timeRef.current || 0;
      // skip the whole draw when nothing moved (paused / idle); a practice session always animates its keys
      const pr = practiceRef && practiceRef.current;
      const live = pr && ((pr.expect && pr.expect.size) || (pr.flash && pr.flash.size));
      if (now === lastTRef.current && !live) return;
      lastTRef.current = now;
      draw(now);
    }

    // Pressing a key on the drawn keyboard (black keys sit on top of white ones).
    function onDown(e) {
      if (!onKeyRef.current || !keyMapRef.current) return;
      const r = canvas.getBoundingClientRect();
      const x = e.clientX - r.left, y = e.clientY - r.top;
      const kbTop = r.height - KEY_H;
      if (y < kbTop) return;
      e.preventDefault();
      let hit = null;
      for (const [m, k] of keyMapRef.current.map) {
        if (x < k.x || x > k.x + k.w) continue;
        if (!k.white && y - kbTop <= KEY_H * 0.62) { hit = m; break; }
        if (k.white && hit === null) hit = m;
      }
      if (hit !== null) onKeyRef.current(hit);
    }
    canvas.addEventListener('pointerdown', onDown);
    // A finger held on a key must never open the phone's copy menu or select the page.
    const quiet = (e) => { if (onKeyRef.current) e.preventDefault(); };
    canvas.addEventListener('touchstart', quiet, { passive: false });
    canvas.addEventListener('contextmenu', quiet);

    lastTRef.current = -1;   // force a first draw for this note set
    rafRef.current = requestAnimationFrame(loop);
    return () => { cancelAnimationFrame(rafRef.current); canvas.removeEventListener('pointerdown', onDown); canvas.removeEventListener('touchstart', quiet); canvas.removeEventListener('contextmenu', quiet); };
  }, [notes, timeRef, range?.[0], range?.[1]]);

  // a changed option shows at once, even while paused
  useEffect(() => { lastTRef.current = -1; }, [hands?.left, hands?.right, labels]);

  return <canvas ref={canvasRef} className="w-full h-full block" style={onKey ? { touchAction: 'none', WebkitUserSelect: 'none', userSelect: 'none', WebkitTouchCallout: 'none' } : undefined} />;
}