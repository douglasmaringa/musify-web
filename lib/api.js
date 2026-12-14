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
    const xhr = new XMLHttpRequest();
    xhr.open('POST', `${API}/jobs`);
    xhr.upload.onprogress = (e) => { if (e.lengthComputable && onProgress) onProgress(e.loaded / e.total); };
    xhr.onload = () => {
      let body = null;
      try { body = JSON.parse(xhr.responseText); } catch {}
      if (xhr.status >= 200 && xhr.status < 300 && body?.job_id) resolve(body.job_id);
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
