'use client';
import { useEffect, useRef } from 'react';

export default function PianoRoll({ notes, duration, currentTime }) {
  const canvasRef = useRef(null);
  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const dpr = window.devicePixelRatio || 1;
    function draw() {
      const cssW = canvas.clientWidth, cssH = canvas.clientHeight;
      if (canvas.width !== cssW * dpr || canvas.height !== cssH * dpr) { canvas.width = cssW*dpr; canvas.height = cssH*dpr; }
      ctx.setTransform(dpr,0,0,dpr,0,0);
      ctx.clearRect(0,0,cssW,cssH);
      ctx.fillStyle = 'rgba(255,255,255,0.015)'; ctx.fillRect(0,0,cssW,cssH);
      if (!notes || notes.length === 0) return;
      const dur = duration || 1;
      let minP = Infinity, maxP = -Infinity;
      for (const n of notes){ if(n.midi<minP)minP=n.midi; if(n.midi>maxP)maxP=n.midi; }
      minP -= 2; maxP += 2;
      const range = Math.max(1, maxP - minP), rowH = cssH/range, padX = 8, W = cssW - padX*2;
      ctx.strokeStyle = 'rgba(255,255,255,0.04)'; ctx.lineWidth = 1;
      const step = dur>120?30:dur>40?10:5;
      for (let t=0;t<=dur;t+=step){ const x=padX+(t/dur)*W; ctx.beginPath(); ctx.moveTo(x,0); ctx.lineTo(x,cssH); ctx.stroke(); }
      for (const n of notes){
        const x=padX+(n.time/dur)*W, w=Math.max(2,(n.duration/dur)*W);
        const y=cssH-(n.midi-minP)*rowH, h=Math.max(2.5,rowH-1.5);
        const hue=28+((n.midi-minP)/range)*170, light=45+(n.velocity||0.6)*18;
        const played=n.time<=currentTime;
        ctx.shadowBlur=played?10:4; ctx.shadowColor=`hsla(${hue},70%,${light}%,${played?0.7:0.3})`;
        ctx.fillStyle=`hsla(${hue},70%,${light}%,${played?0.98:0.55})`;
        roundRect(ctx,x,y-h,w,h,2); ctx.fill();
      }
      ctx.shadowBlur=0;
      const px=padX+(Math.min(currentTime,dur)/dur)*W;
      ctx.strokeStyle='rgba(245,177,76,0.9)'; ctx.lineWidth=1.5;
      ctx.beginPath(); ctx.moveTo(px,0); ctx.lineTo(px,cssH); ctx.stroke();
      ctx.fillStyle='rgba(245,177,76,1)'; ctx.beginPath(); ctx.arc(px,6,3.5,0,Math.PI*2); ctx.fill();
    }
    draw();
  }, [notes, duration, currentTime]);
  return <canvas ref={canvasRef} className="w-full h-full block" />;
}

function roundRect(ctx,x,y,w,h,r){
  const rr=Math.min(r,w/2,h/2);
  ctx.beginPath(); ctx.moveTo(x+rr,y);
  ctx.arcTo(x+w,y,x+w,y+h,rr); ctx.arcTo(x+w,y+h,x,y+h,rr);
  ctx.arcTo(x,y+h,x,y,rr); ctx.arcTo(x,y,x+w,y,rr); ctx.closePath();
}
