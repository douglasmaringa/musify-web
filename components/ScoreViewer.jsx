'use client';
import { useEffect, useRef } from 'react';

function msg(t) {
  return '<div style="color:#9a3b1b;font-size:13px;padding:20px;font-family:monospace;line-height:1.5">' + t + '</div>';
}

export default function ScoreViewer({ xml }) {
  const hostRef = useRef(null);

  useEffect(() => {
    let cancelled = false;
    async function render() {
      const host = hostRef.current;
      if (!xml || !host) return;
      host.innerHTML = '';

      let clean = String(xml).replace(/^\uFEFF/, '').trim();
      if (clean.startsWith('PK')) {
        host.innerHTML = msg('This score came back compressed. Use the MusicXML download and open it in MuseScore.');
        return;
      }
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
        });
        await osmd.load(clean);
        if (cancelled) return;
        osmd.render();
      } catch (e) {
        host.innerHTML = msg('Could not render the score here (' + (e && e.message ? e.message : e) +
          '). The MusicXML still downloaded fine, open it in MuseScore.');
      }
    }
    render();
    return () => { cancelled = true; };
  }, [xml]);

  return (
    <div className="bg-cream rounded-xl p-4 overflow-auto" style={{ maxHeight: 560 }}>
      <div ref={hostRef} />
    </div>
  );
}
