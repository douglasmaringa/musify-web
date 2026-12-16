'use client';

function fmtDur(t) {
  const m = Math.floor(t / 60), s = Math.floor(t % 60);
  return `${m}:${s.toString().padStart(2, '0')}`;
}

const WORKING = {
  queued: 'Waiting in line', loading_audio: 'Reading the audio', separating: 'Isolating the piano',
  transcribing: 'Listening to the notes', analyzing: 'Writing the sheet music',
};

/**
 * Songs kept on the server that anyone can open without uploading.
 * props: items (jobs from GET /library, or null while loading), opening (job id being opened), onOpen(job)
 */
export default function Library({ items, opening, onOpen, unlocked, onLocked, price }) {
  if (!items || items.length === 0) return null;
  const pack = items.filter((j) => j.premium);
  const card = (j) => {
          const done = j.status === 'done';
          const failed = j.status === 'error';
          const locked = !!j.premium && !unlocked;
          return (
            <button
              key={j.id}
              disabled={!done || !!opening}
              onClick={() => (locked ? onLocked(j) : onOpen(j))}
              className={`min-w-0 w-full text-left rounded-2xl border border-edge bg-panel shadow-card px-5 py-4 flex items-center gap-4 lift press
                ${done ? 'hover:border-amber/40 cursor-pointer' : 'opacity-70 cursor-default'}`}
            >
              <div className="w-11 h-11 rounded-xl bg-ink border border-edge flex items-center justify-center shrink-0 text-amber">
                {opening === j.id ? <Spinner /> : locked ? <LockIcon /> : <PlayIcon />}
              </div>
              <div className="min-w-0 flex-1">
                <p className="font-display text-lg leading-snug line-clamp-2">{j.title}</p>
                {done && j.level && <span className="inline-block mt-1 mr-2 rounded-full bg-amber/10 text-amber text-[11px] font-medium px-2 py-0.5">{j.level}</span>}
                {done && !j.premium && <span className="inline-block mt-1 rounded-full bg-emerald-500/10 text-emerald-700 text-[11px] font-medium px-2 py-0.5">Free</span>}
                {done && j.premium && <span className="inline-block mt-1 rounded-full bg-[#1c1a22] text-white text-[11px] font-medium px-2 py-0.5">{unlocked ? 'Yours' : `Unlock${price ? ' · ' + price : ''}`}</span>}
                <p className="text-muted text-xs font-mono mt-1 sm:truncate">
                  {done && `${fmtDur(j.duration || 0)} · ${j.note_count} notes${j.key ? ` · ${j.key}` : ''}`}
                  {failed && 'Could not be processed'}
                  {!done && !failed && `${WORKING[j.status] || 'Processing'}${['separating', 'transcribing'].includes(j.status) ? ` ${Math.round((j.progress || 0) * 100)}%` : '…'}`}
                </p>
                {!done && !failed && (
                  <div className="h-1 rounded-full bg-ink overflow-hidden mt-2"><div className="h-full w-1/3 rounded-full shimmer" /></div>
                )}
              </div>
            </button>
          );
  };
  return (
    <section className="rise mt-10">
      <h2 className="font-display text-3xl">Start with a lesson</h2>
      <p className="text-muted text-sm mt-1 mb-5">{items.filter((j) => !j.premium).length} songs free. Tap one and play along.</p>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {items.filter((j) => !j.premium).map((j) => card(j))}
      </div>
      {pack.length > 0 && (
        <div className="mt-8 rounded-3xl border border-edge bg-panel p-5 sm:p-7">
          <div className="flex flex-wrap items-end justify-between gap-4 mb-5">
            <div>
              <p className="text-amber text-xs font-mono uppercase tracking-[0.2em]">{unlocked ? 'Unlocked' : 'Unlock everything'}</p>
              <h3 className="font-display text-2xl sm:text-3xl mt-1 leading-tight">{pack.length} more songs{unlocked ? ', all yours' : ', plus unlimited songs of your own'}</h3>
              {!unlocked && <p className="text-muted text-sm mt-1">Carols, classics and party songs, each taught step by step. One payment{price ? ` of ${price}` : ''}, yours for good.</p>}
            </div>
            {!unlocked && (
              <button onClick={() => onLocked(null)} className="press rounded-full bg-amber text-white font-medium px-6 py-3 shrink-0">Unlock all{price ? ` · ${price}` : ''}</button>
            )}
          </div>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            {pack.map((j) => card(j))}
          </div>
        </div>
      )}
    </section>
  );
}

function LockIcon() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round"><rect x="5" y="11" width="14" height="9" rx="2" /><path d="M8 11V8a4 4 0 018 0v3" /></svg>; }
function PlayIcon() { return <svg width="16" height="16" viewBox="0 0 24 24" fill="currentColor"><path d="M8 5v14l11-7z" /></svg>; }
function Spinner() {
  return (
    <svg width="17" height="17" viewBox="0 0 24 24" fill="none" className="animate-spin">
      <circle cx="12" cy="12" r="9" stroke="currentColor" strokeWidth="2.5" opacity="0.25" />
      <path d="M21 12a9 9 0 00-9-9" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}
