'use client';

const DB_NAME = 'musify';
const DB_VERSION = 1;
const STORE = 'projects';

function openDB() {
  return new Promise((resolve, reject) => {
    if (typeof indexedDB === 'undefined') {
      reject(new Error('IndexedDB unavailable'));
      return;
    }
    const req = indexedDB.open(DB_NAME, DB_VERSION);
    req.onupgradeneeded = () => {
      const db = req.result;
      if (!db.objectStoreNames.contains(STORE)) {
        const store = db.createObjectStore(STORE, { keyPath: 'id' });
        store.createIndex('createdAt', 'createdAt');
      }
    };
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

function tx(db, mode) {
  return db.transaction(STORE, mode).objectStore(STORE);
}

function wrap(req) {
  return new Promise((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

export function newId() {
  if (typeof crypto !== 'undefined' && crypto.randomUUID) return crypto.randomUUID();
  return Date.now().toString(36) + Math.random().toString(36).slice(2, 10);
}

export function nameFromFile(fileName) {
  return (fileName || '').replace(/\.[^.]+$/, '').replace(/[_-]+/g, ' ').trim() || 'Untitled';
}

export function sortProjects(list) {
  return [...list].sort((a, b) => b.createdAt - a.createdAt);
}

export function fmtDate(ts) {
  const d = new Date(ts);
  return (
    d.toLocaleDateString(undefined, { month: 'short', day: 'numeric' }) +
    ' · ' +
    d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' })
  );
}

/**
 * A project record:
 *  { id, jobId, name, fileName, createdAt, duration, notes[], keyName, tempo,
 *    timeSig, chords[], measures[], stems[], transcribedFrom, warning,
 *    midi: ArrayBuffer, musicxml: string|null }
 * Audio (the original and the separated stems) is NOT stored here: it is
 * streamed from the server by jobId for as long as the server keeps the job.
 * Notes, MIDI and the score live on this device and outlast that.
 */
export async function listProjects() {
  const db = await openDB();
  const all = await wrap(tx(db, 'readonly').getAll());
  db.close();
  // strip the heavy fields for the list view
  return sortProjects(all).map((p) => ({
    id: p.id,
    jobId: p.jobId,
    rev: p.rev || 0,
    name: p.name,
    fileName: p.fileName,
    createdAt: p.createdAt,
    duration: p.duration,
    noteCount: p.notes ? p.notes.length : 0,
    keyName: p.keyName,
    tempo: p.tempo,
    timeSig: p.timeSig,
    isolated: !!(p.stems && p.stems.length),
  }));
}

export async function getProject(id) {
  const db = await openDB();
  const p = await wrap(tx(db, 'readwrite').get(id));
  db.close();
  return p || null;
}

export async function saveProject(project) {
  const db = await openDB();
  await wrap(tx(db, 'readwrite').put(project));
  db.close();
  return project;
}

export async function deleteProject(id) {
  const db = await openDB();
  await wrap(tx(db, 'readwrite').delete(id));
  db.close();
}

export async function renameProject(id, name) {
  const p = await getProject(id);
  if (!p) return null;
  p.name = name;
  return saveProject(p);
}