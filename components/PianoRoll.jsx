'use client';
import { useEffect, useRef } from 'react';

// The notes are drawn once onto a hidden canvas. Each tick of the clock then only copies that picture and draws
// the playhead, instead of redrawing thousands of glowing notes.
export default function PianoRoll({ notes, duration, currentTime }) {
  const canvasRef = useRef(null);
  const layerRef = useRef(null);
  const sizeRef = useRef('');

  function paintNotes(cssW, cssH, dpr) {
    const off = document.createElement('canvas');
    off.width = cssW * dpr; off.height = cssH * dpr;
    const ctx = off.getContext('2d');
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = 'rgba(255,255,255,0.015)'; ctx.fillRect(0, 0, cssW, cssH);
    if (!notes || notes.length === 0) return off;
    const dur = duration || 1;
    let minP = Infinity, maxP = -Infinity;
    for (const n of notes) { if (n.midi < minP) minP = n.midi; if (n.midi > maxP) maxP = n.midi; }
    minP -= 2; maxP += 2;
    const range = Math.max(1, maxP - minP), rowH = cssH / range, padX = 8, W = cssW - padX * 2;
    ctx.strokeStyle = 'rgba(255,255,255,0.04)'; ctx.lineWidth = 1;
    const step = dur > 120 ? 30 : dur > 40 ? 10 : 5;
    for (let t = 0; t <= dur; t += step) { const x = padX + (t / dur) * W; ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, cssH); ctx.stroke(); }
    for (const n of notes) {
      const x = padX + (n.time / dur) * W, w = Math.max(2, (n.duration / dur) * W);
      const y = cssH - (n.midi - minP) * rowH, h = Math.max(2.5, rowH - 1.5);
      const hue = 28 + ((n.midi - minP) / range) * 170, light = 45 + (n.velocity || 0.6) * 18;
      ctx.fillStyle = `hsla(${hue},70%,${light}%,0.9)`;
      ctx.fillRect(x, y - h, w, h);
    }
    return off;
  }

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas || currentTime < 0) return;   // not on screen: nothing to draw
    const dpr = Math.min(window.devicePixelRatio || 1, 2);
    const cssW = canvas.clientWidth, cssH = canvas.clientHeight;
    if (!cssW || !cssH) return;
    const key = `${cssW}x${cssH}:${notes ? notes.length : 0}:${duration}`;
    if (sizeRef.current !== key) {
      canvas.width = cssW * dpr; canvas.height = cssH * dpr;
      layerRef.current = paintNotes(cssW, cssH, dpr);
      sizeRef.current = key;
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(layerRef.current, 0, 0);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const dur = duration || 1, padX = 8, W = cssW - padX * 2;
    const px = padX + (Math.min(currentTime, dur) / dur) * W;
    // dim what has not been played yet
    ctx.fillStyle = 'rgba(11,11,16,0.45)';
    ctx.fillRect(px, 0, cssW - px, cssH);
    ctx.strokeStyle = 'rgba(245,177,76,0.9)'; ctx.lineWidth = 1.5;
    ctx.beginPath(); ctx.moveTo(px, 0); ctx.lineTo(px, cssH); ctx.stroke();
    ctx.fillStyle = 'rgba(245,177,76,1)'; ctx.beginPath(); ctx.arc(px, 6, 3.5, 0, Math.PI * 2); ctx.fill();
  }, [notes, duration, currentTime]);

  return <canvas ref={canvasRef} className="w-full h-full block" />;
}
