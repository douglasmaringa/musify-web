/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ['./app/**/*.{js,jsx}', './components/**/*.{js,jsx}'],
  theme: {
    extend: {
      fontFamily: {
        display: ['Fraunces', 'serif'],
        sans: ['"Hanken Grotesk"', 'system-ui', 'sans-serif'],
        mono: ['"IBM Plex Mono"', 'monospace'],
      },
      colors: {
        ink: '#0b0b10', panel: '#13131c', edge: '#23232f',
        amber: '#f5b14c', amber2: '#e8893b', cream: '#ece6d8', muted: '#8a8698',
      },
    },
  },
  plugins: [],
};
