import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
css = r'''
/* data grid: borders, zebra, resizable columns */
table.dg{border-collapse:separate!important;border-spacing:0;table-layout:fixed;width:auto;min-width:100%}
table.dg th{position:relative;border-bottom:1px solid var(--line-3);border-right:1px solid var(--line);background:var(--bg-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;position:sticky;top:0;z-index:2}
table.dg td{border-bottom:1px solid var(--line-2);border-right:1px solid var(--line-2);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;max-width:none!important}
table.dg tr>*:last-child{border-right:none}
table.dg tr:nth-child(even)>td{background:color-mix(in srgb,var(--bg-term) 60%,var(--bg-1))}
table.dg tr:hover>td{background:var(--hover)!important}
table.dg tr.sel>td{background:var(--sel)!important}
/* Keep the status colours of edited / added / deleted rows in the SQL grid. */
table.dg tr.ed>td{background:var(--yellow-bg)!important}
table.dg tr.del>td{background:var(--red-bg)!important}
table.dg tr.add>td{background:var(--accent-bg)!important}
table.dg td.ch{background:var(--yellow-soft)!important}
table.dg td.editing{overflow:visible}
/* Multi-line values (Redis JSON, ES JSON) keep their line breaks inside the column width. */
table.dg td[style*="pre-wrap"]{white-space:pre-wrap!important;text-overflow:clip}
.dg-rz{position:absolute;right:0;top:0;bottom:0;width:7px;cursor:col-resize;z-index:3;touch-action:none}
.dg-rz::after{content:'';position:absolute;right:2px;top:20%;bottom:20%;width:1px;background:transparent}
th:hover>.dg-rz::after{background:var(--line-4)}
.dg-rz:hover::after,.dg-rz.on::after{top:0;bottom:0;width:2px;right:2px;background:var(--accent)!important}
.dg-tip{position:fixed;z-index:100;background:var(--bg-4);border:1px solid var(--line-3);border-radius:5px;padding:2px 8px;font-size:11.5px;font-family:Consolas,"Microsoft YaHei",monospace;color:var(--text);pointer-events:none;box-shadow:0 4px 12px var(--shadow)}
'''
if '/* data grid: borders, zebra' not in s:
    io.open(p, 'w', encoding='utf8').write(s + css)
print('ok')
