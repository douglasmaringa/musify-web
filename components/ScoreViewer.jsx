'use client';
import { useEffect, useRef, useState } from 'react';

function msg(t) {
  return '<div style="color:#9a3b1b;font-size:13px;padding:20px;font-family:monospace;line-height:1.5">' + t + '</div>';
}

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
 * props:
 *   xml          MusicXML string
 *   title        used for the printed page
 *   measures     start time in seconds of every bar (optional)
 *   currentTime  playhead in seconds
 *   follow       move the cursor and scroll along while true
 */
export default function ScoreViewer({ xml, title, measures, currentTime, follow }) {
  const hostRef = useRef(null);
  const scrollRef = useRef(null);
  const osmdRef = useRef(null);
  const barRef = useRef(-1);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setReady(false);
    osmdRef.current = null;
    barRef.current = -1;
    async function render() {
      const host = hostRef.current;
      if (!xml || !host) return;
      host.innerHTML = '';

      let clean = String(xml).replace(/^﻿/, '').trim();
      const lt = clean.indexOf('<');
      if (lt === -1) { host.innerHTML = msg('No notation was returned for this clip.'); return; }
      if (lt > 0) clean = clean.slice(lt);
      if (!clean.startsWith('<?xml')) clean = '<?xml version="1.0" encoding="UTF-8"?>\n' + clean;

      try {
        const { OpenSheetMusicDisplay } = await import('opensheetmusicdisplay');
        if (cancelled) return;
        const osmd = new OpenSheetMusicDisplay(host, {
          autoResize: true,
          backend: 'svg',
          drawingParameters: 'default',
          drawTitle: true,
          drawSubtitle: false,
          drawPartNames: false,
          followCursor: false,
          cursorsOptions: [{ type: 1, color: '#f5b14c', alpha: 0.35, follow: false }],
        });
        await osmd.load(clean);
        if (cancelled) return;
        osmd.zoom = host.clientWidth < 560 ? 0.62 : 0.85;
        osmd.render();
        osmdRef.current = osmd;
        setReady(true);
      } catch (e) {
        host.innerHTML = msg('Could not draw the score here (' + (e && e.message ? e.message : e) +
          '). Download the MusicXML and open it in MuseScore.');
      }
    }
    render();
    return () => { cancelled = true; };
  }, [xml]);

  // Follow playback bar by bar.
  useEffect(() => {
    const osmd = osmdRef.current;
    if (!ready || !osmd || !measures?.length) return;
    const cursor = osmd.cursor;
    if (!cursor) return;
    if (!follow && currentTime === 0) { try { cursor.hide(); } catch {} barRef.current = -1; return; }
    const bar = barAt(measures, currentTime);
    if (bar === barRef.current) return;
    try {
      if (bar < barRef.current || barRef.current < 0) cursor.reset();
      cursor.show();
      let guard = 0;
      while (!cursor.iterator.EndReached && cursor.iterator.CurrentMeasureIndex < bar && guard++ < 20000) cursor.next();
      barRef.current = bar;
      const el = cursor.cursorElement;
      const box = scrollRef.current;
      if (el && box) {
        const top = el.getBoundingClientRect().top - box.getBoundingClientRect().top + box.scrollTop;
        if (top < box.scrollTop + 20 || top > box.scrollTop + box.clientHeight - 220) {
          box.scrollTo({ top: Math.max(0, top - 60), behavior: 'smooth' });
        }
      }
    } catch {}
  }, [currentTime, follow, ready, measures]);

  function print() {
    const svgs = hostRef.current?.querySelectorAll('svg');
    if (!svgs?.length) return;
    const w = window.open('', '_blank');
    if (!w) return;
    const safe = String(title || 'Score').replace(/[<>&]/g, '');
    w.document.write(
      '<!doctype html><html><head><title>' + safe + '</title><style>' +
      '@page{margin:12mm} body{margin:0;background:#fff} svg{display:block;width:100%;height:auto;page-break-inside:avoid}' +
      '</style></head><body>' +
      Array.from(svgs).map((s) => s.outerHTML).join('') +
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
      <div ref={scrollRef} className="rounded-xl border border-edge bg-[#fffdf8] p-2 sm:p-4 overflow-auto" style={{ maxHeight: '70vh' }}>
        {!ready && xml && <p className="text-[#555] text-sm font-mono p-4">Drawing the score…</p>}
        <div ref={hostRef} />
      </div>
    </div>
  );
}
