// Where the API lives. In production the app and the API share an origin, under
// the same base path (for example /musify). For local development set
// NEXT_PUBLIC_API=http://localhost:8000/musify/api in .env.local.
export const BASE = process.env.NEXT_PUBLIC_BASE || '';
export const API = process.env.NEXT_PUBLIC_API || `${BASE}/api`;

export const audioUrl = (jobId, name, download) =>
  `${API}/jobs/${jobId}/audio/${name}.mp3${download ? '?download=1' : ''}`;

export async function getJob(jobId) {
  const res = await fetch(`${API}/jobs/${jobId}`, { cache: 'no-store' });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`Server answered ${res.status}`);
  return res.json();
}

// Uploads with a progress callback (fetch cannot report upload progress).
export function createJob(file, mode, onProgress) {
  return new Promise((resolve, reject) => {
    const fd = new FormData();
    fd.append('file', file);
    fd.append('mode', mode);
    fd.append('who', who());
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}/jobs`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && body?.job_id) resolve(body.job_id);
      else if (xhr.status === 402) reject(Object.assign(new Error(body?.error || 'No songs left'), { needsPack: true }));
      else if (xhr.status === 413) reject(new Error('That file is too large. The limit is 200 MB.'));
      else reject(new Error(body?.error || `Upload failed (${xhr.status})`));
    };
    xhr.onerror = () => reject(new Error('Could not reach the server. Check your connection and try again.'));
    xhr.send(fd);
  });
}

export async function getLibrary() {
  const res = await fetch(`${API}/library`, { cache: 'no-store' });
  return res.ok ? res.json() : [];
}

// Finished score pages (SVG text), drawn on the server.
export async function getScorePages(jobId, layout, count) {
  const pages = await Promise.all(
    Array.from({ length: count }, (_, i) =>
      fetch(`${API}/jobs/${jobId}/score/${layout}/${i + 1}.svg`).then((r) => {
        if (!r.ok) throw new Error('missing page');
        return r.text();
      })),
  );
  return pages;
}

export const videoUrl = (jobId) => `${API}/jobs/${jobId}/video`;

// ------------------------------------------------------------------ who is visiting, and what they may upload
// No accounts: the browser keeps an anonymous id. It is what free uploads and bought song packs are counted against.
export const BRAND = process.env.NEXT_PUBLIC_BRAND || 'Playnotos';

function stored(key, make) {
  try {
    let v = localStorage.getItem(key);
    if (!v && make) { v = make(); if (v) localStorage.setItem(key, v); }
    return v || '';
  } catch { return make ? make() : ''; }
}

export function who() {
  if (typeof window === 'undefined') return '';
  if (!window.__who) {
    window.__who = stored('who.v1', () => Array.from(crypto.getRandomValues(new Uint8Array(12)), (b) => (b % 36).toString(36)).join('') + Date.now().toString(36));
  }
  return window.__who;
}

// Where the visitor came from (the ad's campaign), kept from their first visit.
export function src() {
  if (typeof window === 'undefined') return '';
  return stored('src.v1', () => {
    const q = new URLSearchParams(window.location.search);
    return (q.get('utm_campaign') || q.get('utm_source') || (q.get('fbclid') ? 'facebook' : '')).slice(0, 60);
  });
}

// A visit only counts once a person has shown up: a touch, a key, a scroll, or five seconds with the page in view.
let humanReady = null;
function human() {
  if (!humanReady) {
    humanReady = new Promise((resolve) => {
      const signs = ['pointerdown', 'touchstart', 'keydown', 'scroll'];
      const yes = () => { signs.forEach((n) => removeEventListener(n, yes, true)); resolve(); };
      signs.forEach((n) => addEventListener(n, yes, { capture: true, passive: true }));
      setTimeout(() => { if (document.visibilityState === 'visible') yes(); }, 5000);
    });
  }
  return humanReady;
}

// Where and on what the app is being used, in the broadest terms: no address, no exact place.
function setting() {
  let tz = '';
  try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone || ''; } catch {}
  const w = window.innerWidth, touch = (navigator.maxTouchPoints || 0) > 0;
  return { human: true, tz, path: window.__screen || 'home', dev: w < 600 ? 'phone' : touch && w < 1100 ? 'tablet' : 'computer' };
}

export function track(e, extra) {
  if (typeof window === 'undefined') return;
  human().then(() => {
    try {
      const body = JSON.stringify({ e, who: who(), src: src(), ...setting(), ...(extra || {}) });
      if (navigator.sendBeacon) navigator.sendBeacon(`${API}/event`, new Blob([body], { type: 'application/json' }));
      else fetch(`${API}/event`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body, keepalive: true });
    } catch {}
  });
}

export const reportProblem = (text) => fetch(`${API}/report`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ text, ...setting() }) }).catch(() => {});

export async function getMe() {
  const res = await fetch(`${API}/me?who=${who()}`, { cache: 'no-store' });
  return res.ok ? res.json() : null;
}

async function post(path, body) {
  const res = await fetch(`${API}/${path}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || 'Please try again.');
  return data;
}

export const startCheckout = () => post('checkout', { who: who(), src: src() });
export const restorePack = (email) => post('restore', { who: who(), email });
export async function confirmPaid(sessionId) {
  const res = await fetch(`${API}/confirm?session_id=${encodeURIComponent(sessionId)}&who=${who()}`, { cache: 'no-store' });
  return res.ok ? res.json() : null;
}
