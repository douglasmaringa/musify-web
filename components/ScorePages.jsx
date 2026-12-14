'use client';
import { useEffect, useRef, useState } from 'react';
import { getScorePages } from '../lib/api';

// index of the last bar that starts at or before t
function barAt(measures, t) {
  let lo = 0, hi = measures.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (measures[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return ans;
}

/**
 * Sheet music as pages the server has already drawn. The browser only places them on screen and
 * colours the bar being played, so opening this view costs almost nothing.
 *
 * props: jobId, pages {wide, narrow}, title, measures[], currentTime, follow, active (is this view on screen),
 *        onMissing() when the server no longer has the pages
 */
export default function ScorePages({ jobId, pages, variant, title, measures, currentTime, follow, active, onMissing }) {
  const prefix = variant === 'easy' ? 'easy-' : '';
  const hostRef = useRef(null);
  const scrollRef = useRef(null);
  const barsRef = useRef([]);
  const nowRef = useRef(-1);
  const [ready, setReady] = useState(false);
  const [layout, setLayout] = useState(null);

  // phone or computer: decided once, when the view is first shown
  useEffect(() => {
    if (!active || layout) return;
    setLayout(window.innerWidth < 700 && pages.narrow ? 'narrow' : 'wide');
  }, [active, layout, pages]);

  useEffect(() => {
    if (!layout) return;
    let off = false;
    setReady(false);
    getScorePages(jobId, prefix + layout, pages[layout])
      .then((svgs) => {
        if (off || !hostRef.current) return;
        hostRef.current.innerHTML = svgs.map((s) => `<div class="score-page">${s}</div>`).join('');
        barsRef.current = Array.from(hostRef.current.querySelectorAll('g.measure'));
        nowRef.current = -1;
        setReady(true);
      })
      .catch(() => { if (!off && onMissing) onMissing(); });
    return () => { off = true; };
  }, [jobId, layout, prefix, pages]);

  // colour the bar being played and keep it in view
  useEffect(() => {
    if (!ready || !active || !measures?.length) return;
    const bars = barsRef.current;
    const idle = !follow && currentTime === 0;
    const bar = idle ? -1 : Math.min(bars.length - 1, barAt(measures, currentTime));
    if (bar === nowRef.current) return;
    if (nowRef.current >= 0) bars[nowRef.current]?.classList.remove('now');
    nowRef.current = bar;
    if (bar < 0) return;
    const el = bars[bar];
    if (!el) return;
    el.classList.add('now');
    const box = scrollRef.current;
    if (box) {
      const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
      if (top < box.scrollTop + 10 || top > box.scrollTop + box.clientHeight - 200) {
        box.scrollTo({ top: Math.max(0, top - 50), behavior: 'smooth' });
      }
    }
  }, [currentTime, follow, ready, active, measures]);

  async function print() {
    let svgs;
    try { svgs = await getScorePages(jobId, prefix + 'wide', pages.wide); } catch { return; }
    const w = window.open('', '_blank');
    if (!w) return;
    const safe = String(title || 'Score').replace(/[<>&]/g, '');
    w.document.write(
      '<!doctype html><html><head><title>' + safe + '</title><style>' +
      '@page{margin:10mm} body{margin:0;background:#fff} .p{page-break-after:always} .p:last-child{page-break-after:auto} svg{display:block;width:100%;height:auto}' +
      '</style></head><body>' + svgs.map((s) => '<div class="p">' + s + '</div>').join('') +
      '<script>window.onload=function(){setTimeout(function(){window.print()},300)}<\/script></body></html>',
    );
    w.document.close();
  }

  return (
    <div>
      <div className="flex justify-end mb-2">
        <button onClick={print} disabled={!ready}
          className="inline-flex items-center gap-2 rounded-full border border-edge text-cream px-4 py-2 hover:border-amber/50 transition-colors text-sm disabled:opacity-40">
          Print / save as PDF
        </button>
      </div>
      <div ref={scrollRef} className="rounded-xl border border-edge p-2 sm:p-4 overflow-auto score-sheet" style={{ maxHeight: '72vh' }}>
        {!ready && <p className="text-[#555] text-sm font-mono p-4">Loading the score…</p>}
        <div ref={hostRef} />
      </div>
    </div>
  );
}
