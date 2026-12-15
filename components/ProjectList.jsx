'use client';
import { useState } from 'react';
import { fmtDate } from '../lib/db';

function fmtDur(t) {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

export default function ProjectList({ projects, onOpen, onNew, onDelete, onRename }) {
  const [editingId, setEditingId] = useState(null);
  const [draft, setDraft] = useState('');

  function startRename(p, e) {
    e.stopPropagation();
    setEditingId(p.id);
    setDraft(p.name);
  }

  function commitRename(id) {
    const name = draft.trim();
    if (name) onRename(id, name);
    setEditingId(null);
  }

  if (projects === null) {
    return (
      <div className="rise mt-10 text-center py-20">
        <p className="text-muted font-mono text-sm">Loading your songs…</p>
      </div>
    );
  }

  return (
    <section className="rise mt-10" style={{ animationDelay: '0.06s' }}>
      <div className="flex items-end justify-between mb-6 flex-wrap gap-4">
        <div>
          <h2 className="font-display text-2xl">Your songs</h2>
          <p className="text-muted text-sm font-mono mt-1">
            {projects.length === 0
              ? 'Nothing here yet'
              : `${projects.length} saved · stored on this device`}
          </p>
        </div>
        <button
          onClick={onNew}
          className="inline-flex items-center gap-2 rounded-full bg-amber text-white font-semibold px-5 py-2.5 hover:bg-amber2 transition-colors"
        >
          <PlusIcon /> Add a song
        </button>
      </div>

      {projects.length === 0 ? (
        <div
          onClick={onNew}
          className="cursor-pointer rounded-2xl border border-dashed border-edge bg-panel shadow-card px-8 py-20 text-center hover:border-amber/40 transition-colors"
        >
          <div className="mx-auto w-14 h-14 rounded-full border border-edge flex items-center justify-center mb-5 bg-ink">
            <svg width="22" height="22" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.6" className="text-amber">
              <path d="M9 18V5l12-2v13" strokeLinecap="round" strokeLinejoin="round" />
              <circle cx="6" cy="18" r="3" />
              <circle cx="18" cy="16" r="3" />
            </svg>
          </div>
          <p className="font-display text-xl mb-1">Add a song you love</p>
          <p className="text-muted text-sm">Any song or video becomes a step-by-step piano lesson. Your first one is free.</p>
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-3">
          {projects.map((p) => (
            <div
              key={p.id}
              onClick={() => editingId !== p.id && onOpen(p.id)}
              className="group min-w-0 cursor-pointer rounded-2xl border border-edge bg-panel shadow-card px-4 sm:px-5 py-4 flex items-center gap-3 sm:gap-5 hover:border-amber/40 lift"
            >
              <div className="w-11 h-11 rounded-xl bg-ink border border-edge flex items-center justify-center shrink-0 text-amber">
                <NoteIcon />
              </div>

              <div className="min-w-0 flex-1">
                {editingId === p.id ? (
                  <input
                    autoFocus
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    onClick={(e) => e.stopPropagation()}
                    onBlur={() => commitRename(p.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') commitRename(p.id);
                      if (e.key === 'Escape') setEditingId(null);
                    }}
                    className="bg-ink border border-amber/50 rounded-lg px-2 py-1 text-cream text-[15px] w-full max-w-sm outline-none"
                  />
                ) : (
                  <p className="font-display text-lg truncate">{p.name}</p>
                )}
                <p className="text-muted text-xs font-mono mt-0.5 truncate">
                  {fmtDate(p.createdAt)} · {p.noteCount} notes · {fmtDur(p.duration || 0)}
                  {p.keyName ? ` · ${p.keyName}` : ''}
                  {p.tempo ? ` · ${p.tempo} BPM` : ''}
                  {p.isolated ? ' · isolated' : ''}
                </p>
              </div>

              <div className="flex items-center gap-1 shrink-0 sm:opacity-0 group-hover:opacity-100 transition-opacity">
                <button
                  onClick={(e) => startRename(p, e)}
                  title="Rename"
                  className="text-muted hover:text-cream p-2 transition-colors"
                >
                  <PencilIcon />
                </button>
                <button
                  onClick={(e) => {
                    e.stopPropagation();
                    if (confirm(`Delete "${p.name}"? This cannot be undone.`)) onDelete(p.id);
                  }}
                  title="Delete"
                  className="text-muted hover:text-amber2 p-2 transition-colors"
                >
                  <TrashIcon />
                </button>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}

function PlusIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2.2" strokeLinecap="round"><path d="M12 5v14M5 12h14" /></svg>;
}
function NoteIcon() {
  return <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M9 18V5l12-2v13" /><circle cx="6" cy="18" r="3" /><circle cx="18" cy="16" r="3" /></svg>;
}
function PencilIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M12 20h9" /><path d="M16.5 3.5a2.1 2.1 0 013 3L7 19l-4 1 1-4z" /></svg>;
}
function TrashIcon() {
  return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round"><path d="M3 6h18M8 6V4h8v2M19 6l-1 14H6L5 6" /></svg>;
}