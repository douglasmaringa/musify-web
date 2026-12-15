const { chromium } = require('playwright');
const jobs = [
  ['/home/claude/fbp/profile.png', 1024, 1024, { logo: '1' }],
  ['/home/claude/fbp/cover.jpg', 1640, 624, { h: 'Learn <em>any song</em> on piano', s: 'Falling keys that wait for you. One hand at a time.', shot: 'lesson', hs: '6.4', pw: '22', ph: '34', oy: '100%' }],
  ['images/Playnotos-square-1-any-song.png', 1080, 1080, { h: 'Learn <em>any song</em> on piano', s: 'Add a song you love. It becomes a lesson that waits for you.', shot: 'lesson', hs: '8', oy: '100%' }],
  ['images/Playnotos-square-2-waits-for-you.png', 1080, 1080, { h: 'The song <em>waits</em> for you', s: 'Notes fall to the keys and stop until you play them. No rushing.', shot: 'lesson', hs: '8', oy: '100%' }],
  ['images/Playnotos-square-3-step-by-step.png', 1080, 1080, { h: 'Listen. Right hand. Left hand. <em>Together.</em>', s: 'Every song is taught in four small steps, a few bars at a time.', shot: 'stars', hs: '6.6', oy: '20%' }],
  ['images/Playnotos-square-4-sheet-music.png', 1080, 1080, { h: 'Sheet music <em>included</em>', s: 'Every lesson comes with the score, ready to print.', shot: 'sheet', hs: '8', oy: '100%' }],
  ['images/Playnotos-feed-4x5-any-song.png', 1080, 1350, { h: 'Learn <em>any song</em> on piano', s: 'Add a song you love. It becomes a lesson that waits for you.', shot: 'lesson', hs: '7', oy: '100%', pw: '34', ph: '78' }],
  ['images/Playnotos-link-1200x628.png', 1200, 628, { h: 'Learn <em>any song</em> on piano', s: 'Falling keys that wait for you. One hand at a time.', shot: 'lesson', hs: '8', pw: '26', ph: '50', oy: '100%' }],
];
(async () => {
  const b = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--no-sandbox', '--allow-file-access-from-files'] });
  for (const [out, w, h, o] of jobs) {
    const p = await b.newPage({ viewport: { width: w, height: h } });
    await p.goto('file:///home/claude/work/pn-ads/promo.html?' + new URLSearchParams(o).toString());
    await p.waitForTimeout(700);
    await p.screenshot(out.endsWith('.jpg') ? { path: out, type: 'jpeg', quality: 90 } : { path: out });
    await p.close();
  }
  await b.close();
})();
