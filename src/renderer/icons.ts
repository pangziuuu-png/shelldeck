/**
 * Line icons from the 2026-11-30 redesign (Open Design project, index.html symbol set): 24 grid,
 * 1.7 stroke, round caps and joins. Replaces emoji, which render differently on every machine.
 *
 * icon('home') returns a fresh <svg> each call (no <use>/<symbol> sheet, so the same element works
 * in the main window and in tab pop-out windows).
 */
const NS = 'http://www.w3.org/2000/svg';

/** Inner markup per icon (static strings from the design, never user data). */
const P: Record<string, string> = {
  home: '<path d="M3.5 11 12 3.5 20.5 11"/><path d="M5.8 9.6v10.7h12.4V9.6"/><path d="M9.7 20.3v-6.1h4.6v6.1"/>',
  tree: '<rect x="3" y="9.5" width="5" height="5" rx="1.2"/><rect x="16" y="4.5" width="5" height="5" rx="1.2"/><rect x="16" y="14.5" width="5" height="5" rx="1.2"/><path d="M8 12h4V7h4"/><path d="M12 12v5h4"/>',
  console: '<rect x="2.8" y="4" width="18.4" height="14" rx="2"/><path d="M2.8 8.4h18.4"/><path d="M5.6 6.2h.01M8 6.2h.01"/><path d="M8.5 20.6h7"/><path d="m9.4 12.2 2 1.8-2 1.8"/><path d="M13.2 15.8h2.6"/>',
  cert: '<path d="M14 20.5H5.2a1.6 1.6 0 0 1-1.6-1.6V5.1a1.6 1.6 0 0 1 1.6-1.6h13.6a1.6 1.6 0 0 1 1.6 1.6v5.4"/><path d="M7.4 8h9.2M7.4 11.6h5"/><circle cx="17.6" cy="15.6" r="2.9"/><path d="m16 18.2-.8 3.3 2.4-1.2 2.4 1.2-.8-3.3"/>',
  cmdlist: '<path d="m4.4 8.2 3.2 3.2-3.2 3.2"/><path d="M10.8 9.4h8.8M10.8 13.4h8.8M4.4 18.6h15.2"/>',
  tunnel: '<rect x="3" y="8.5" width="5.5" height="7" rx="1.5"/><rect x="15.5" y="8.5" width="5.5" height="7" rx="1.5"/><path d="M9.4 12h5.2"/><path d="m12.6 10 2 2-2 2"/>',
  lan: '<rect x="2.8" y="5" width="7.4" height="5.6" rx="1.2"/><rect x="13.8" y="13.4" width="7.4" height="5.6" rx="1.2"/><path d="M6.5 10.6v2.6a2.2 2.2 0 0 0 2.2 2.2h5.1"/><path d="m11.9 13.5 1.9 1.9-1.9 1.9"/><path d="M17.5 13.4v-2.6a2.2 2.2 0 0 0-2.2-2.2h-5.1"/><path d="m12.1 10.5-1.9-1.9 1.9-1.9"/>',
  history: '<path d="M3.8 12a8.2 8.2 0 1 0 2.4-5.8"/><path d="M3.6 4.4v3.8h3.8"/><path d="M12 8v4.4l3 1.8"/>',
  toolbox: '<rect x="2.8" y="7.6" width="18.4" height="12.4" rx="1.8"/><path d="M8.6 7.6V5.4a1.4 1.4 0 0 1 1.4-1.4h4a1.4 1.4 0 0 1 1.4 1.4v2.2"/><path d="M2.8 12.6h18.4"/><path d="M9.6 11.2v2.8M14.4 11.2v2.8"/>',
  team: '<circle cx="9" cy="8.2" r="3.3"/><path d="M3.2 19.6a5.8 5.8 0 0 1 11.6 0"/><path d="M15.4 5.2a3.3 3.3 0 0 1 0 6"/><path d="M17.6 14.2a5.8 5.8 0 0 1 3.2 5.4"/>',
  gear: '<circle cx="12" cy="12" r="6.2"/><circle cx="12" cy="12" r="2.9"/><path d="M18.2 12h2.4M3.4 12h2.4M15.1 6.6l1.2-2.1M7.7 19.5l1.2-2.1M8.9 6.6 7.7 4.5M16.3 19.5l-1.2-2.1"/>',
  lock: '<rect x="4.2" y="10.4" width="15.6" height="10.4" rx="2.2"/><path d="M8 10.4V7.2a4 4 0 0 1 8 0v3.2"/>',
  unlock: '<rect x="4.2" y="10.4" width="15.6" height="10.4" rx="2.2"/><path d="M8 10.4V7.2a4 4 0 0 1 7.7-1.6"/>',
  terminal: '<rect x="2.8" y="4.4" width="18.4" height="15.2" rx="2"/><path d="m6.6 9.6 2.8 2.8-2.8 2.8"/><path d="M11.8 15.4h5.6"/>',
  plus: '<path d="M12 5v14M5 12h14"/>',
  import: '<path d="M12 3.4v11"/><path d="m7.6 10.2 4.4 4.4 4.4-4.4"/><path d="M4.4 19.8h15.2"/>',
  download: '<path d="M12 3.8v11.6"/><path d="m7.4 11 4.6 4.4 4.6-4.4"/><path d="M4 15v3.4A1.6 1.6 0 0 0 5.6 20h12.8a1.6 1.6 0 0 0 1.6-1.6V15"/>',
  search: '<circle cx="10.6" cy="10.6" r="6.4"/><path d="m15.4 15.4 4.6 4.6"/>',
  chev: '<path d="m9 5 7 7-7 7"/>',
  'chev-l': '<path d="m15 5-7 7 7 7"/>',
  alert: '<path d="M10.4 4.4 2.8 17.8a1.8 1.8 0 0 0 1.6 2.7h15.2a1.8 1.8 0 0 0 1.6-2.7L13.6 4.4a1.8 1.8 0 0 0-3.2 0Z"/><path d="M12 9.4v4.4M12 17h.01"/>',
  shield: '<path d="M12 3.2 5 5.8v5.6c0 4.4 3 8 7 9.4 4-1.4 7-5 7-9.4V5.8Z"/><path d="m9.2 12 2 2 3.8-3.8"/>',
  ban: '<circle cx="12" cy="12" r="8.6"/><path d="M5.9 5.9l12.2 12.2"/>',
  link: '<path d="M10 13.6a4 4 0 0 0 5.7 0l2.8-2.8a4 4 0 0 0-5.7-5.7l-1.2 1.2"/><path d="M14 10.4a4 4 0 0 0-5.7 0l-2.8 2.8a4 4 0 0 0 5.7 5.7l1.2-1.2"/>',
  sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2.8v2.2M12 19v2.2M2.8 12H5M19 12h2.2M5.5 5.5l1.6 1.6M16.9 16.9l1.6 1.6M18.5 5.5l-1.6 1.6M7.1 16.9l-1.6 1.6"/>',
  moon: '<path d="M19.8 14.6A8.2 8.2 0 0 1 9.4 4.2a8.2 8.2 0 1 0 10.4 10.4Z"/>',
  check: '<path d="m4.6 12.6 4.8 4.8L19.4 7.4"/>',
  x: '<path d="M6 6l12 12M18 6 6 18"/>',
  more: '<circle cx="5.6" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/><circle cx="18.4" cy="12" r="1.6" fill="currentColor" stroke="none"/>',
  popout: '<path d="M14 4h6v6"/><path d="M20 4 11.6 12.4"/><path d="M18 13.8v4.6a1.6 1.6 0 0 1-1.6 1.6H5.6A1.6 1.6 0 0 1 4 18.4V7.6A1.6 1.6 0 0 1 5.6 6h4.6"/>',
};
/** Thicker strokes where the design uses them (small marks). */
const STROKE: Record<string, string> = { chev: '2.4', 'chev-l': '2.2', x: '2', check: '2', search: '1.8', alert: '1.8', ban: '1.8' };

export type IconName = keyof typeof P;

export function icon(name: IconName, cls = ''): SVGSVGElement {
  const s = document.createElementNS(NS, 'svg');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('fill', 'none');
  s.setAttribute('stroke', 'currentColor');
  s.setAttribute('stroke-width', STROKE[name] ?? '1.7');
  s.setAttribute('stroke-linecap', 'round');
  s.setAttribute('stroke-linejoin', 'round');
  s.setAttribute('aria-hidden', 'true');
  s.setAttribute('class', `od-icon${cls ? ' ' + cls : ''}`);
  s.innerHTML = P[name] ?? ''; // static markup above
  return s;
}
