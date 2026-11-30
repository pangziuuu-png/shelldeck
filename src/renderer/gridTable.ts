/**
 * Turns a plain <table> into a data grid: cell borders, zebra rows, and
 * draggable column edges. Double-click an edge to fit the column to its content.
 *
 * Works on tables built by h(): call `gridify(table, key?)` after the rows are in.
 * With a `key`, widths are saved per key (e.g. "sql:shop.t_device") and restored.
 */
const KEY = 'sd.cols.';
const MIN = 40;
const MAX_FIT = 600;

function load(key?: string): Record<string, number> {
  if (!key) return {};
  try { return JSON.parse(localStorage.getItem(KEY + key) ?? '{}'); } catch { return {}; }
}
function save(key: string | undefined, w: Record<string, number>) {
  if (!key) return;
  try { localStorage.setItem(KEY + key, JSON.stringify(w)); } catch { /* quota */ }
}

function headerRow(t: HTMLTableElement): HTMLTableRowElement | null {
  return (t.tHead?.rows[0] ?? t.rows[0]) as HTMLTableRowElement | null;
}

/** Column name used for persistence: the header's own text, without the type hint. */
function colName(th: HTMLTableCellElement, i: number) {
  return (th.dataset.col ?? th.childNodes[0]?.textContent ?? th.textContent ?? String(i)).trim() || String(i);
}

/** Measures the widest cell in column i (header included) using the table's own font. */
function fitWidth(t: HTMLTableElement, i: number) {
  // Measure in the table's own window (it may be in a tab pop-out).
  const doc = t.ownerDocument, view = doc.defaultView ?? window;
  const probe = doc.createElement('span');
  probe.style.cssText = 'position:absolute;visibility:hidden;white-space:nowrap;left:-9999px;top:0';
  doc.body.appendChild(probe);
  let w = 0;
  const rows = [...t.rows].slice(0, 500);
  for (const r of rows) {
    const c = r.cells[i] as HTMLTableCellElement | undefined;
    if (!c) continue;
    const cs = view.getComputedStyle(c);
    probe.style.font = cs.font;
    probe.textContent = c.textContent ?? '';
    const pad = parseFloat(cs.paddingLeft) + parseFloat(cs.paddingRight) + (c.tagName === 'TH' ? 14 : 2);
    w = Math.max(w, probe.offsetWidth + pad);
  }
  probe.remove();
  return Math.min(MAX_FIT, Math.max(MIN, Math.ceil(w)));
}

/**
 * Data tables appear in many places (query results, index lists, history…) and
 * are rebuilt often. Watch a root and gridify every data table as it arrives.
 * Form-like tables opt out by class. A table can name its width key with
 * data-grid-key; others size to content each time.
 */
// Document tables (Markdown preview) wrap their text and keep a normal layout: never gridified.
// Monitor tables are small read-only lists with their own fixed column widths: no grid either.
const SKIP = '.td-cols,.rk-tbl,.keys-tbl,.dg-off,.kv,.ip-list table,.md table,.mon-tbl';
export function autoGrid(root: HTMLElement) {
  const run = () => {
    root.querySelectorAll('table:not(.dg)').forEach((t) => {
      if ((t as HTMLElement).matches(SKIP) || (t as HTMLElement).closest('.mask')) return;
      if (!(t as HTMLTableElement).rows.length) return;
      gridify(t as HTMLTableElement, (t as HTMLElement).dataset.gridKey);
    });
  };
  let queued = false;
  new MutationObserver(() => {
    if (queued) return;
    queued = true;
    requestAnimationFrame(() => { queued = false; run(); });
  }).observe(root, { childList: true, subtree: true });
  run();
}

/** Set one column of an already gridified table by its column name. */
function applyWidth(t: HTMLTableElement, name: string, w: number) {
  (t as any).__setColW?.(name, w);
}

/**
 * `defaults`: starting width per column (px) instead of fitting to content. Use it for tables
 * rebuilt with live data (monitor): fitted widths would change every time a number gets longer.
 */
export function gridify(t: HTMLTableElement, key?: string, opts: { autoFit?: boolean; defaults?: number[] } = {}) {
  const hr = headerRow(t);
  if (!hr) return t;
  t.classList.add('dg');
  const ths = [...hr.cells] as HTMLTableCellElement[];
  const saved = load(key);
  // A colgroup lets one width per column drive every row, and table-layout:fixed
  // makes the browser honour it instead of reflowing on long cell text.
  let cg = t.querySelector(':scope > colgroup') as HTMLTableColElement | null;
  if (!cg) {
    cg = document.createElement('colgroup') as unknown as HTMLTableColElement;
    for (let i = 0; i < ths.length; i++) cg.appendChild(document.createElement('col'));
    t.insertBefore(cg, t.firstChild);
  }
  const cols = [...cg.children] as HTMLTableColElement[];
  // The table is exactly as wide as its columns. If that's narrower than the pane, the last column
  // takes up the slack, but only on screen: its stored width stays what the user set, so dragging
  // any other column moves its edge 1:1 with the mouse (the old min-width:100% spread every drag
  // over all columns, so a column barely moved, or snapped back on release).
  const stored = (j: number) => parseFloat(cols[j].dataset.w ?? cols[j].style.width) || MIN;
  const layout = () => {
    const sum = cols.reduce((s, _c, j) => s + stored(j), 0);
    const room = (t.parentElement?.clientWidth ?? sum) - 2;
    const last = cols.length - 1;
    cols.forEach((c, j) => { c.style.width = `${j === last ? stored(j) + Math.max(0, room - sum) : stored(j)}px`; });
    t.style.width = `${Math.max(sum, room)}px`;
  };
  const setW = (i: number, w: number) => {
    cols[i].dataset.w = String(w);
    layout();
  };
  // Initial widths: saved > fitted to content (capped) so first view looks tidy.
  ths.forEach((th, i) => {
    const name = colName(th, i);
    const w = saved[name] ?? opts.defaults?.[i] ?? (opts.autoFit === false ? Math.max(MIN, th.offsetWidth) : Math.min(fitWidth(t, i), th.dataset.max ? Number(th.dataset.max) : 360));
    setW(i, w);
  });
  t.style.tableLayout = 'fixed';
  (t as any).__setColW = (name: string, w: number) => { const j = ths.findIndex((th, k) => colName(th, k) === name); if (j >= 0) setW(j, w); };
  // Pane resized: refill the slack (stops observing once the table is gone).
  if (t.parentElement && typeof ResizeObserver !== 'undefined') {
    // From the table's window: an observer from the main window doesn't see a pop-out's layout.
    const RO = ((t.ownerDocument.defaultView ?? window) as Window & typeof globalThis).ResizeObserver;
    const ro = new RO(() => { if (!t.isConnected) { ro.disconnect(); return; } layout(); });
    ro.observe(t.parentElement);
  }

  ths.forEach((th, i) => {
    if (th.querySelector('.dg-rz')) return;
    const rz = document.createElement('div');
    rz.className = 'dg-rz';
    rz.title = '拖动调整列宽，双击自动适应内容';
    // Clicks on the handle must not sort the column.
    rz.addEventListener('click', (e) => e.stopPropagation());
    rz.addEventListener('dblclick', (e) => {
      e.stopPropagation();
      const w = fitWidth(t, i);
      setW(i, w);
      const s = load(key); s[colName(th, i)] = w; save(key, s);
    });
    rz.addEventListener('pointerdown', (e: PointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      e.stopPropagation();
      const x0 = e.clientX;
      // Start from the width the column has on screen (for the last column that includes any
      // slack it's filling), so the edge stays under the mouse from the first pixel.
      const w0 = Math.round(th.getBoundingClientRect().width) || stored(i);
      // The table may be in a tab pop-out window: listen, draw and style in that window.
      const doc = t.ownerDocument, win = (doc.defaultView ?? window) as Window;
      const tip = doc.createElement('div');
      tip.className = 'dg-tip';
      doc.body.appendChild(tip);
      doc.body.classList.add('sd-dragging-x');
      rz.classList.add('on');
      let w = w0;
      let raf = 0;
      // Listen on the window, not the handle: if the table is rebuilt mid-drag (live data), the
      // handle disappears, and pointer capture with it. The window still gets every move / up.
      const move = (ev: PointerEvent) => {
        w = Math.max(MIN, Math.round(w0 + ev.clientX - x0));
        tip.textContent = `${colName(th, i)} · ${w}px`;
        tip.style.left = `${ev.clientX + 12}px`;
        tip.style.top = `${ev.clientY + 12}px`;
        if (!raf) raf = win.requestAnimationFrame(() => { raf = 0; setW(i, w); });
      };
      const up = () => {
        win.removeEventListener('pointermove', move, true);
        win.removeEventListener('pointerup', up, true);
        win.removeEventListener('pointercancel', up, true);
        win.removeEventListener('blur', onBlur);
        if (raf) win.cancelAnimationFrame(raf);
        setW(i, w);
        tip.remove();
        doc.body.classList.remove('sd-dragging-x');
        rz.classList.remove('on');
        const s = load(key); s[colName(th, i)] = w; save(key, s);
        // Live data may have rebuilt the table during the drag: the table on screen is then a new
        // one that was laid out before this width was saved. Apply it there too.
        if (!t.isConnected && key) for (const nt of doc.querySelectorAll<HTMLTableElement>(`table.dg[data-grid-key="${CSS.escape(key)}"]`)) applyWidth(nt, colName(th, i), w);
      };
      // Only the window losing focus ends the drag (element blur events reach window listeners too).
      const onBlur = (ev: FocusEvent) => { if (ev.target === win) up(); };
      win.addEventListener('pointermove', move, true);
      win.addEventListener('pointerup', up, true);
      win.addEventListener('pointercancel', up, true);
      // Alt-Tab / losing focus mid-drag would otherwise leave the resize cursor stuck.
      win.addEventListener('blur', onBlur);
    });
    th.appendChild(rz);
  });
  // Full text on hover when it's cut off.
  t.addEventListener('mouseover', (e) => {
    const c = (e.target as HTMLElement).closest('td') as HTMLTableCellElement | null;
    if (c && !c.title && c.scrollWidth > c.clientWidth) c.title = c.textContent ?? '';
  });
  return t;
}
