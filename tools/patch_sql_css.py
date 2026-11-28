import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
marker = '/* splitter + sql v2 */'
if marker not in s:
    s += r'''
/* splitter + sql v2 */
.sd-row{display:flex;min-width:0;min-height:0}
.sd-row-x{flex-direction:row}.sd-row-y{flex-direction:column}
.sd-row>.sd-flex{flex:1 1 0;min-width:0;min-height:0}
.sd-row>.sd-fixed{min-width:0;min-height:0}
.sd-split{flex:0 0 5px;background:transparent;position:relative;z-index:3;touch-action:none}
.sd-split-x{cursor:col-resize;margin:0 -2px}.sd-split-y{cursor:row-resize;margin:-2px 0}
.sd-split::after{content:'';position:absolute;background:var(--line);transition:background .12s}
.sd-split-x::after{left:2px;top:0;bottom:0;width:1px}.sd-split-y::after{top:2px;left:0;right:0;height:1px}
.sd-split:hover::after,.sd-split.on::after{background:var(--accent)}
.sd-split-x:hover::after,.sd-split-x.on::after{left:1px;width:3px}
.sd-split-y:hover::after,.sd-split-y.on::after{top:1px;height:3px}
body.sd-dragging-x,body.sd-dragging-x *{cursor:col-resize!important;user-select:none!important}
body.sd-dragging-y,body.sd-dragging-y *{cursor:row-resize!important;user-select:none!important}
body.sd-dragging-x iframe,body.sd-dragging-y iframe,body.sd-dragging-x .xterm,body.sd-dragging-y .xterm{pointer-events:none}

.sql-pane2{display:grid;grid-template-rows:minmax(0,1fr) 26px;min-height:0}
.sq-main{height:100%}
.sq-left{display:flex;flex-direction:column;background:var(--bg-1);min-width:0}
.sq-lt{display:flex;gap:4px;padding:8px 8px 6px}.sq-lt .in{flex:1;min-width:0;padding:5px 9px}
.sq-kinds{display:flex;flex-wrap:wrap;gap:5px;padding:0 8px 8px;border-bottom:1px solid var(--line);align-items:center}
.sq-k{font-size:11.5px;padding:1px 9px;border-radius:10px;border:1px solid var(--line-3);color:var(--text-3);cursor:pointer;white-space:nowrap;user-select:none}
.sq-k.on{border-color:var(--accent-line);color:var(--accent);background:var(--accent-soft)}
.sq-sys{font-size:11.5px;color:var(--text-3);display:flex;align-items:center;gap:3px;margin-left:auto;white-space:nowrap}
.sq-tree{overflow:auto;flex:1;padding:6px 4px;font-size:12.5px}
.sq-tree .n{display:flex;align-items:center;gap:6px;padding:3px 8px;border-radius:4px;white-space:nowrap;cursor:pointer;min-width:0;user-select:none}
.sq-tree .n:hover{background:var(--hover)}.sq-tree .n.sel{background:var(--sel);color:var(--text-hi)}
.sq-tree .n .nm{overflow:hidden;text-overflow:ellipsis;min-width:0}
.sq-tree .n small{margin-left:auto;color:var(--text-3);font-size:11px;flex:none;padding-left:6px}
.sq-tree .tw{width:12px;flex:none;text-align:center;color:var(--text-3);font-size:11px}
.sq-tree .l1{padding-left:22px}.sq-tree .l2{padding-left:36px}.sq-tree .l3{padding-left:54px;font-size:12px}
.sq-tree .l3 .nm{font-family:Consolas,"Microsoft YaHei",monospace}
.pk{font-size:10px;flex:none}
.sq-right{display:flex;flex-direction:column;min-width:0;min-height:0}
.sq-tabs{display:flex;background:var(--bg-1);border-bottom:1px solid var(--line);flex:0 0 34px;overflow-x:auto;overflow-y:hidden}
.sq-t{display:flex;align-items:center;gap:6px;padding:0 12px;color:var(--text-2);border-right:1px solid var(--line-2);cursor:pointer;white-space:nowrap;font-size:12.5px;max-width:220px;user-select:none}
.sq-t .nm{overflow:hidden;text-overflow:ellipsis}
.sq-t.on{background:var(--bg);color:var(--text-hi);box-shadow:inset 0 -2px 0 var(--accent)}
.sq-t .x{color:var(--line-4);margin-left:4px;font-size:11px}.sq-t .x:hover{color:var(--red)}
.sq-t.add{color:var(--text-3)}
.sq-body{flex:1;min-height:0;position:relative}
.sq-sub{position:absolute;inset:0}
.sq-edbox{display:flex;flex-direction:column;min-height:0}
.sq-ed{flex:1;min-height:0;border:none!important;border-radius:0!important;background:var(--bg-term)!important;resize:none!important;padding:12px 14px!important;font-size:13px!important;line-height:1.55;tab-size:2}
.sqlbar{display:flex;align-items:center;gap:6px;padding:6px 10px;border-top:1px solid var(--line-2);border-bottom:1px solid var(--line);background:var(--bg-1);flex-wrap:wrap}
.sqlbar .btn{white-space:nowrap}
.sqlbar .kb{opacity:.65;font-size:11px;margin-left:4px}
.sq-sub .results{overflow:auto}
.sq-tv{display:flex;flex-direction:column}
.sq-th{display:flex;align-items:center;gap:10px;padding:8px 12px;border-bottom:1px solid var(--line);flex-wrap:wrap}
.sq-th .nm{color:var(--text-hi);font-size:13.5px}
.sq-th .btn{padding:3px 10px;white-space:nowrap}.sq-th .btn.on{border-color:var(--accent-line);color:var(--accent);background:var(--accent-soft)}
.sq-filt{display:flex;align-items:center;gap:6px;padding:6px 12px;border-bottom:1px solid var(--line-2);background:var(--bg-1)}
.sq-filt .in{padding:4px 9px;font-size:12px}.sq-filt .in:first-of-type{flex:1;min-width:120px}
.sq-filt .btn{white-space:nowrap;padding:3px 12px}
.sq-filt>span{font-size:12px;white-space:nowrap}
.sq-grid{flex:1;min-height:0;overflow:auto}
.sq-grid table{border-collapse:separate;border-spacing:0}
.sq-grid th{position:sticky;top:0;z-index:1;cursor:pointer;white-space:nowrap;user-select:none}
.sq-grid th small{color:var(--text-3);font-weight:400;margin-left:4px;font-size:10.5px}
.sq-grid td{font-family:Consolas,"Microsoft YaHei",monospace;font-size:12px;white-space:nowrap;max-width:360px;overflow:hidden;text-overflow:ellipsis;padding:5px 10px}
.sq-grid td:first-child{position:sticky;left:0;background:var(--bg-1);z-index:0}
.sq-grid tr:hover td{background:var(--hover)}
.sq-grid td.null{color:var(--text-3);font-style:italic}
.sq-grid tr.ed td{background:var(--yellow-bg)}
.sq-grid td.ch{background:var(--yellow-soft)!important;color:var(--yellow);box-shadow:inset 0 0 0 1px var(--yellow-line)}
.sq-grid tr.del td{text-decoration:line-through;color:var(--red);background:var(--red-bg)}
.sq-grid tr.add td{background:var(--accent-bg)}
.sq-grid td.editing{padding:0;overflow:visible;max-width:none}
.sq-cell{width:100%;min-width:140px;border:1px solid var(--accent);background:var(--bg);color:var(--text);padding:4px 8px;font-size:12px;resize:none;outline:none;display:block}
.sq-null{display:flex;gap:3px;align-items:center;font-size:11px;color:var(--text-3);padding:2px 6px;background:var(--bg-4);font-family:"Segoe UI","Microsoft YaHei",sans-serif}
.sq-foot{display:flex;align-items:center;gap:10px;padding:6px 12px;border-top:1px solid var(--line);background:var(--bg-1);font-size:12px;flex-wrap:wrap}
.sq-foot .btn{padding:3px 10px;white-space:nowrap}.sq-foot .in{padding:3px 6px;font-size:12px}
.sq-alt{flex:1;min-height:0;overflow:auto}
.sq-alt td{font-size:12px}
.sq-ddlbar{display:flex;gap:10px;align-items:center;padding:8px 12px}
.sq-ddl{padding:4px 14px 14px;white-space:pre-wrap;font-size:12.5px;line-height:1.6;color:var(--text-code)}
.sq-prev{max-height:50vh;overflow:auto;white-space:pre-wrap;background:var(--bg-term);padding:10px;border-radius:6px;font-size:12px;line-height:1.55}
'''
    io.open(p, 'w', encoding='utf8').write(s)
print('ok')
