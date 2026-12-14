/** @type {import('tailwindcss').Config} */
export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{js,ts,jsx,tsx}'],
  theme: {
    extend: {
      colors: {
        obsidian: '#0b0f19',
        synd: {
          bg: 'var(--synd-bg-app)',
          panel: 'var(--synd-bg-panel)',
          elevated: 'var(--synd-bg-elevated)',
          border: 'var(--synd-border)',
          fg: 'var(--synd-text)',
          muted: 'var(--synd-muted)',
          accent: 'var(--synd-accent)',
        },
      },
      fontFamily: {
        mono: [
          'ui-monospace',
          'SFMono-Regular',
          'Menlo',
          'Monaco',
          'Consolas',
          'Liberation Mono',
          'Courier New',
          'monospace',
        ],
      },
    },
  },
  plugins: [],
};

