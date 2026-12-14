'use client';

// Loads the sampled piano exactly once per browser session and reuses it
// across every project view. Reloading samples on each mount was slow.
//
// Local dev uses the Tone.js CDN. On a deployed server (where the page is
// served over https from your own domain), set:
//   NEXT_PUBLIC_PIANO_BASE=/salamander/
// in .env.local so the samples come from the same origin.

const BASE = process.env.NEXT_PUBLIC_PIANO_BASE || 'https://tonejs.github.io/audio/salamander/';
const LOAD_TIMEOUT_MS = 25000;

const URLS = {
  A0: 'A0.mp3', C1: 'C1.mp3', 'D#1': 'Ds1.mp3', 'F#1': 'Fs1.mp3',
  A1: 'A1.mp3', C2: 'C2.mp3', 'D#2': 'Ds2.mp3', 'F#2': 'Fs2.mp3',
  A2: 'A2.mp3', C3: 'C3.mp3', 'D#3': 'Ds3.mp3', 'F#3': 'Fs3.mp3',
  A3: 'A3.mp3', C4: 'C4.mp3', 'D#4': 'Ds4.mp3', 'F#4': 'Fs4.mp3',
  A4: 'A4.mp3', C5: 'C5.mp3', 'D#5': 'Ds5.mp3', 'F#5': 'Fs5.mp3',
  A5: 'A5.mp3', C6: 'C6.mp3', 'D#6': 'Ds6.mp3', 'F#6': 'Fs6.mp3',
  A6: 'A6.mp3', C7: 'C7.mp3', 'D#7': 'Ds7.mp3', 'F#7': 'Fs7.mp3',
  A7: 'A7.mp3', C8: 'C8.mp3',
};

let samplerPromise = null;

export async function getPiano() {
  const Tone = await import('tone');
  await Tone.start();
  if (!samplerPromise) {
    samplerPromise = new Promise((resolve, reject) => {
      const s = new Tone.Sampler({
        urls: URLS,
        baseUrl: BASE,
        onload: () => resolve(s),
        onerror: (e) => { samplerPromise = null; reject(e); },
      }).toDestination();
      setTimeout(() => { if (!s.loaded) { samplerPromise = null; reject(new Error('Piano samples timed out')); } }, LOAD_TIMEOUT_MS);
    });
  }
  const sampler = await samplerPromise;
  return { Tone, sampler };
}

export function isPianoLoaded() {
  return samplerPromise !== null;
}

export function midiToName(m) {
  const names = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
  return names[m % 12] + (Math.floor(m / 12) - 1);
}