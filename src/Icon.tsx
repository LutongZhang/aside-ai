import React from 'react';

const paths = {
  shield: 'M12 3 3 7v5c0 5 9 9 9 9s9-4 9-9V7l-9-4Zm-4 9 3 3 5-6',
  folder: 'M3 7V4h6l2 3h10v13H3V7Z',
  capture: 'M8 3H3v5m13-5h5v5M3 16v5h5m13-5v5h-5M7 7h10v10H7Z',
  file: 'M14 3H5v18h14V8l-5-5ZM14 3v5h5',
  terminal: 'm4 7 5 5-5 5m9 0h7M2 3h20v18H2V3Z',
  refresh: 'M20 7v5h-5M4 17v-5h5M5.5 6.5a8 8 0 0 1 13 0L20 12M4 12l1.5 5.5a8 8 0 0 0 13 0',
  warning: 'm12 3 10 18H2L12 3Zm0 6v5m0 3h.01',
  down: 'M12 5v14m-5-5 5 5 5-5',
  plus: 'M12 5v14M5 12h14',
  search: 'm21 21-4.4-4.4M19 11a8 8 0 1 1-16 0 8 8 0 0 1 16 0',
  chat: 'M21 11.5a8.5 8.5 0 0 1-8.5 8.5H4l-2 2v-9.5a8.5 8.5 0 1 1 19-1Z',
  arrow: 'M12 19V5m-5 5 5-5 5 5',
  chevron: 'm9 5 7 7-7 7',
  back: 'm15 5-7 7 7 7',
  close: 'm6 6 12 12M6 18 18 6',
  trash: 'M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7m4-7v7',
  check: 'm5 12 4 4L19 6',
  bookmark: 'M6 4h12v17l-6-4-6 4V4Z',
  copy: 'M8 8h12v12H8zM16 8V4H4v12h4',
  moon: 'M20.8 13.5A9 9 0 0 1 10.5 3.2a9 9 0 1 0 10.3 10.3Z',
  sun: 'M12 3V1m0 22v-2M3 12H1m22 0h-2M4.2 4.2 2.8 2.8m18.4 18.4-1.4-1.4m0-15.6 1.4-1.4M2.8 21.2l1.4-1.4M17 12a5 5 0 1 1-10 0 5 5 0 0 1 10 0',
  locate: 'M12 2v4m0 12v4M2 12h4m12 0h4M19 12a7 7 0 1 1-14 0 7 7 0 0 1 14 0',
  book: 'M12 6c-3-3-7-3-10-2v15c3-1 7-1 10 2m0-15c3-3 7-3 10-2v15c-3-1-7-1-10 2V6Z',
  export: 'M12 3v12m-4-4 4 4 4-4M5 16v5h14v-5',
  menu: 'M4 6h16M4 12h16M4 18h16',
  sliders: 'M4 7h16M4 17h16M8 4v6m8 4v6',
  spark: 'm12 3 2.3 6.7L21 12l-6.7 2.3L12 21l-2.3-6.7L3 12l6.7-2.3L12 3Z',
  edit: 'm16 3 5 5-13 13H3v-5L16 3ZM13 6l5 5',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0',
  layers: 'm12 3 10 6-10 6L2 9l10-6ZM2 13l10 6 10-6M2 17l10 6 10-6'
};

export function Icon({ name, size = 18, className = '' }: { name: keyof typeof paths; size?: number; className?: string }) {
  return <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.65" strokeLinecap="round" strokeLinejoin="round" className={className} aria-hidden="true"><path d={paths[name]} /></svg>;
}
