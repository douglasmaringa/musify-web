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
        // Light theme. The names are kept from the first version: ink is the page, cream is the text.
        ink: '#f6f4ef', panel: '#ffffff', edge: '#e3dfd6',
        amber: '#d9480f', amber2: '#b93a0a', cream: '#1c1a22', muted: '#726d7d',
        stage: '#0d0d13',
      },
      boxShadow: { card: '0 1px 2px rgba(28,26,34,0.04), 0 8px 24px -12px rgba(28,26,34,0.12)' },
    },
  },
  plugins: [],
};
