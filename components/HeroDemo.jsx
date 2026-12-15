'use client';

// A small moving picture of what a lesson looks like: coloured notes fall onto a keyboard and the keys light up.
// It is drawn with plain boxes and CSS, so it costs nothing to load.
const WHITE = 10;
const NOTES = [
  { key: 2, delay: 0, len: 46, hand: 'r' }, { key: 2, delay: 0.6, len: 46, hand: 'r' },
  { key: 6, delay: 1.2, len: 46, hand: 'r' }, { key: 6, delay: 1.8, len: 46, hand: 'r' },
  { key: 7, delay: 2.4, len: 46, hand: 'r' }, { key: 7, delay: 3.0, len: 46, hand: 'r' },
  { key: 6, delay: 3.6, len: 92, hand: 'r' },
  { key: 0, delay: 0, len: 110, hand: 'l' }, { key: 1, delay: 2.4, len: 110, hand: 'l' },
];
const LOOP = 4.8;

export default function HeroDemo() {
  return (
    <div className="hero-demo relative rounded-3xl overflow-hidden bg-stage shadow-card border border-black/20 select-none" aria-hidden="true">
      <div className="absolute top-3 left-3 right-3 flex items-center justify-between text-white/85 text-xs font-mono z-10">
        <span className="rounded-full bg-white/10 px-2.5 py-1">Right hand · Part 1</span>
        <span className="rounded-full bg-emerald-500/90 text-white px-2.5 py-1">★★★ Well played</span>
      </div>
      <div className="relative h-[200px] sm:h-[250px] overflow-hidden">
        {NOTES.map((n, i) => (
          <span key={i} className="hero-note absolute rounded-md"
            style={{
              left: `calc(${(n.key / WHITE) * 100}% + 3px)`, width: `calc(${100 / WHITE}% - 6px)`, height: n.len,
              background: n.hand === 'r' ? 'hsl(150,62%,45%)' : 'hsl(205,68%,55%)',
              animationDelay: `${n.delay - LOOP}s`, animationDuration: `${LOOP}s`,
            }} />
        ))}
      </div>
      <div className="relative flex h-[74px] bg-white">
        {Array.from({ length: WHITE }, (_, k) => (
          <span key={k} className="hero-key flex-1 border-r border-black/15 last:border-r-0 rounded-b-md"
            style={{ animationDelay: `${(NOTES.find((n) => n.key === k)?.delay ?? 99) + 1.55 - LOOP}s`, animationDuration: `${LOOP}s`, animationName: NOTES.some((n) => n.key === k) ? undefined : 'none' }} />
        ))}
        {[0, 1, 3, 4, 5, 7, 8].map((k) => (
          <span key={k} className="absolute top-0 bg-[#1c1a22] rounded-b" style={{ left: `calc(${((k + 1) / WHITE) * 100}% - 3.2%)`, width: '6.4%', height: 44 }} />
        ))}
      </div>
    </div>
  );
}
