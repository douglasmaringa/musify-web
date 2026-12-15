'use client';

import { useEffect, useRef, useState } from 'react';
import { track } from '../lib/api';

const MAX_SECONDS = 180;
const MIN_SECONDS = 8;

const fmt = (t) => `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}`;

/**
 * Record a song with the device's microphone, for people who have no file to upload: play the song on another
 * speaker, or play it yourself on a piano. The recording is checked for sound and played back before it is sent,
 * so a silent or wrong take never uses up a song.
 */
export default function Recorder({ disabled, onRecorded }) {
  const [state, setState] = useState('idle'); // idle | asking | recording | review
  const [seconds, setSeconds] = useState(0);
  const [level, setLevel] = useState(0);
  const [problem, setProblem] = useState('');
  const [take, setTake] = useState(null); // { file, url, seconds }
  const r = useRef({});

  const supported = typeof window !== 'undefined' && !!navigator.mediaDevices?.getUserMedia && typeof MediaRecorder !== 'undefined';

  function release() {
    const s = r.current;
    cancelAnimationFrame(s.raf);
    clearInterval(s.clock);
    try { s.stream?.getTracks().forEach((t) => t.stop()); } catch {}
    try { s.ctx?.close(); } catch {}
    // Give the loudspeaker back on iPhone, or the lesson would play through the earpiece.
    try { if (navigator.audioSession) navigator.audioSession.type = 'playback'; } catch {}
    r.current = {};
  }
  useEffect(() => () => { release(); }, []);
  useEffect(() => () => { if (take?.url) URL.revokeObjectURL(take.url); }, [take]);

  async function start() {
    setProblem('');
    setTake(null);
    setState('asking');
    track('record_start');
    try {
      try { if (navigator.audioSession) navigator.audioSession.type = 'play-and-record'; } catch {}
      // Music, not speech: the phone's voice clean-up would eat the notes.
      const stream = await navigator.mediaDevices.getUserMedia({
        audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 1 },
      });
      const mime = ['audio/mp4', 'audio/webm;codecs=opus', 'audio/webm', 'audio/ogg'].find((m) => MediaRecorder.isTypeSupported?.(m)) || '';
      const rec = new MediaRecorder(stream, mime ? { mimeType: mime, audioBitsPerSecond: 128000 } : undefined);
      const chunks = [];
      const s = (r.current = { stream, rec, peak: 0, loud: 0, frames: 0, began: performance.now() });
      rec.ondataavailable = (e) => { if (e.data && e.data.size) chunks.push(e.data); };
      rec.onstop = () => {
        const took = (performance.now() - s.began) / 1000;
        const quiet = s.frames > 0 && (s.peak < 0.03 || s.loud / s.frames < 0.05);
        const type = rec.mimeType || mime || 'audio/webm';
        const blob = new Blob(chunks, { type });
        release();
        setLevel(0);
        if (took < MIN_SECONDS) {
          setState('idle');
          setProblem(`That was only ${Math.round(took)} seconds. Record at least ${MIN_SECONDS} seconds of the song.`);
          track('record_error', { detail: 'too short' });
          return;
        }
        if (quiet || blob.size < 2000) {
          setState('idle');
          setProblem('We heard almost nothing. Turn the music up, hold the phone closer to the speaker and try again.');
          track('record_error', { detail: 'too quiet' });
          return;
        }
        const ext = type.includes('mp4') ? 'm4a' : type.includes('ogg') ? 'ogg' : 'webm';
        const file = new File([blob], `My recording.${ext}`, { type });
        setTake({ file, url: URL.createObjectURL(blob), seconds: took });
        setState('review');
        track('record_done', { detail: `${Math.round(took)}s ${ext}` });
      };

      // A live level meter, which also tells us afterwards whether anything was heard at all.
      const Ctx = window.AudioContext || window.webkitAudioContext;
      const ctx = (s.ctx = new Ctx());
      const node = ctx.createAnalyser();
      node.fftSize = 1024;
      ctx.createMediaStreamSource(stream).connect(node);
      const buf = new Float32Array(node.fftSize);
      const meter = () => {
        node.getFloatTimeDomainData(buf);
        let peak = 0;
        for (let i = 0; i < buf.length; i++) { const v = Math.abs(buf[i]); if (v > peak) peak = v; }
        s.peak = Math.max(s.peak, peak);
        s.frames += 1;
        if (peak > 0.02) s.loud += 1;
        setLevel(Math.min(1, peak * 2.2));
        s.raf = requestAnimationFrame(meter);
      };
      meter();

      rec.start(1000);
      setSeconds(0);
      s.clock = setInterval(() => {
        const t = (performance.now() - s.began) / 1000;
        setSeconds(t);
        if (t >= MAX_SECONDS) stop();
      }, 250);
      setState('recording');
    } catch (e) {
      release();
      setState('idle');
      const denied = e && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
      setProblem(denied
        ? 'The microphone is blocked. Allow it for this site in your browser settings, then try again.'
        : 'We could not start the microphone on this device. You can upload a file instead.');
      track('record_error', { detail: denied ? 'mic blocked' : `mic failed ${String(e?.name || '').slice(0, 30)}` });
    }
  }

  function stop() {
    const s = r.current;
    clearInterval(s.clock);
    try { if (s.rec && s.rec.state !== 'inactive') s.rec.stop(); } catch { release(); setState('idle'); }
  }

  if (!supported) return null;

  return (
    <div className="rounded-2xl border border-edge bg-panel p-5 sm:p-6 mt-4">
      <div className="flex items-start gap-4">
        <div className="w-11 h-11 shrink-0 rounded-full bg-amber/10 text-amber flex items-center justify-center">
          <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round"><rect x="9" y="3" width="6" height="11" rx="3" /><path d="M5 11a7 7 0 0014 0M12 18v3" /></svg>
        </div>
        <div className="min-w-0 flex-1">
          <p className="font-display text-xl leading-tight">No file? Record the song</p>
          <p className="text-muted text-sm mt-1 leading-relaxed">
            Play the song on another speaker, or play it yourself on a piano, and hold this device close.
            Up to 3 minutes. A quiet room gives a better lesson.
          </p>

          {state === 'idle' && (
            <button disabled={disabled} onClick={start} className="press mt-4 rounded-full bg-amber text-white font-medium px-6 py-3 disabled:opacity-50">
              Start recording
            </button>
          )}
          {state === 'asking' && <p className="text-sm mt-4">Waiting for the microphone… tap Allow if your device asks.</p>}

          {state === 'recording' && (
            <div className="mt-4">
              <div className="flex items-center gap-3">
                <span className="w-3 h-3 rounded-full bg-red-500 pulse-dot" />
                <span className="font-mono tabular-nums text-lg">{fmt(seconds)}</span>
                <span className="text-muted text-sm">of {fmt(MAX_SECONDS)}</span>
              </div>
              <div className="h-3 rounded-full bg-ink border border-edge mt-3 overflow-hidden" aria-label="Sound level">
                <div className="h-full rounded-full transition-[width] duration-75" style={{ width: `${Math.round(level * 100)}%`, background: level > 0.08 ? '#16a34a' : '#d1c9bd' }} />
              </div>
              <p className="text-muted text-xs mt-1.5">{level > 0.08 ? 'Hearing the music.' : 'Very quiet: turn the music up or move closer.'}</p>
              <button onClick={stop} className="press mt-4 rounded-full bg-[#1c1a22] text-white font-medium px-6 py-3">
                Stop{seconds < MIN_SECONDS ? ` (at least ${MIN_SECONDS}s)` : ''}
              </button>
            </div>
          )}

          {state === 'review' && take && (
            <div className="mt-4">
              <p className="text-sm mb-2">Listen back ({fmt(take.seconds)}). If you can hear the song clearly, make the lesson.</p>
              <audio src={take.url} controls className="w-full" />
              <div className="flex flex-wrap gap-3 mt-4">
                <button disabled={disabled} onClick={() => { const f = take.file; setTake(null); setState('idle'); onRecorded(f); }}
                  className="press rounded-full bg-amber text-white font-medium px-6 py-3 disabled:opacity-50">Make my lesson</button>
                <button onClick={start} className="press rounded-full border border-edge bg-panel font-medium px-6 py-3">Record again</button>
              </div>
            </div>
          )}

          {problem && <p className="text-amber2 text-sm mt-3">{problem}</p>}
        </div>
      </div>
    </div>
  );
}
