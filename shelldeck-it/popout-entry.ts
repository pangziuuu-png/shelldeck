// Prototype: can a live xterm pane be moved into a child window (same renderer, window.open) and
// keep rendering, re-fitting and taking input, then move back?
import '../shelldeck/node_modules/@xterm/xterm/css/xterm.css';
import { Terminal } from '../shelldeck/node_modules/@xterm/xterm';
import { FitAddon } from '../shelldeck/node_modules/@xterm/addon-fit';

const w = window as any;
const pane = document.createElement('div');
pane.style.cssText = 'position:absolute;inset:0;background:#0f1115';
const box = document.createElement('div');
box.style.cssText = 'position:absolute;inset:8px';
pane.append(box);
document.body.append(pane);
const term = new Terminal({ fontSize: 14, theme: { background: '#0f1115' } });
const fit = new FitAddon();
term.loadAddon(fit);
term.open(box);
fit.fit();
let n = 0;
setInterval(() => term.write(`\r\nline ${++n} ${'x'.repeat(30)}`), 100);
w.__typed = '';
term.onData((d) => { w.__typed += d; });
new ResizeObserver(() => { try { fit.fit(); } catch { /* no layout */ } }).observe(box);

let child: Window | null = null;
w.__popOut = () => {
  child = window.open('about:blank', 'pane-1', 'width=700,height=420');
  if (!child) return;
  const d = child.document;
  d.title = 'ShellDeck · 独立窗口';
  // Copy every stylesheet into the child (xterm needs its CSS).
  for (const s of document.querySelectorAll('style,link[rel=stylesheet]')) d.head.append(s.cloneNode(true));
  d.body.style.cssText = 'margin:0;background:#0f1115';
  d.body.append(d.adoptNode(pane));
  // Tell xterm about the new window (DPR, focus, rAF).
  (term as any)._core?._coreBrowserService && ((term as any)._core._coreBrowserService.window = child);
  child.addEventListener('beforeunload', () => { document.body.append(document.adoptNode(pane)); (term as any)._core._coreBrowserService.window = window; });
};
w.__state = () => ({
  inChild: pane.ownerDocument !== document,
  cols: term.cols, rows: term.rows,
  boxW: Math.round(box.getBoundingClientRect().width),
  lastLine: term.buffer.active.getLine(term.buffer.active.baseY + term.rows - 1)?.translateToString(true).slice(0, 20),
  canvasOrRows: box.querySelectorAll('.xterm-rows > div, canvas').length,
});
w.__ready = true;
