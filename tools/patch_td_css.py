import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
marker = '/* table designer */'
if marker not in s:
    s += r'''
/* table designer */
.td-dlg{width:min(1300px,94vw);height:min(860px,92vh);display:flex;flex-direction:column}
.td-dlg .dlg-head{flex:none}
.td-meta{display:flex;align-items:center;gap:8px;padding:10px 16px;border-bottom:1px solid var(--line-2);flex-wrap:wrap;flex:none}
.td-meta .in{width:auto;padding:4px 9px}
.td-tabs{display:flex;gap:4px;padding:0 12px;border-bottom:1px solid var(--line);flex:none}
.td-tabs span{padding:8px 14px;color:var(--text-2);cursor:pointer;white-space:nowrap}.td-tabs .on{color:var(--text-hi);box-shadow:inset 0 -2px 0 var(--accent)}
.td-body{flex:1;min-height:0;display:flex;flex-direction:column}
.td-scroll{flex:1;min-height:0;overflow:auto}
.td-cols{width:100%}
.td-cols th{position:sticky;top:0;z-index:1;white-space:nowrap}
.td-cols td{padding:3px 6px}
.td-cols td .in{padding:4px 8px;font-size:12.5px}
.td-cols td.c{text-align:center;width:52px}
.td-cols td:first-child{width:30px;text-align:center}
.td-cols td:nth-child(2){width:190px}.td-cols td:nth-child(3){width:150px}.td-cols td:nth-child(4){width:100px}.td-cols td:nth-child(8){width:170px}
.td-cols tr.sel td{background:var(--sel)}
.td-tool{display:flex;gap:6px;align-items:center;padding:8px 14px;border-top:1px solid var(--line-2);flex-wrap:wrap;flex:none}
.td-tool .btn{white-space:nowrap}
.td-idxcols{display:flex;flex-wrap:wrap;gap:5px}
.td-chip{font-family:Consolas,"Microsoft YaHei",monospace;font-size:12px;padding:1px 9px;border-radius:10px;border:1px solid var(--line-3);color:var(--text-3);cursor:pointer;user-select:none}
.td-chip.on{border-color:var(--accent-line);color:var(--accent);background:var(--accent-soft)}
.td-prevbox{flex:0 0 170px;border-top:1px solid var(--line);background:var(--bg-term);padding:8px 16px;display:flex;flex-direction:column;min-height:0}
.td-prev{flex:1;overflow:auto;white-space:pre-wrap;font-size:12px;line-height:1.55;color:var(--text-code);margin:0}
.td-prev.r{color:var(--red)}
.td-dlg .dlg-foot{flex:none;display:flex;align-items:center;gap:8px}
'''
    io.open(p, 'w', encoding='utf8').write(s)
print('ok')
