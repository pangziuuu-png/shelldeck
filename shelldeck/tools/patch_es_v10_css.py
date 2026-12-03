import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
css = r'''
/* es v10: collapsible cluster info, field autocomplete, example menu */
.es-mid{display:flex;flex-direction:column;min-width:0;min-height:0}
.es-mid>.es-strip{display:none}
.es-mid>.kf-main{flex:1;min-height:0}
.es-mid.collapsed{flex:0 0 30px!important;width:30px!important}
.es-mid.collapsed>.kf-main{display:none}
.es-mid.collapsed>.es-strip{display:flex;align-items:flex-start;justify-content:center;height:100%;background:var(--bg-1);cursor:pointer;color:var(--text-2);font-size:12px;writing-mode:vertical-rl;padding:10px 0}
.es-mid.collapsed>.es-strip:hover{color:var(--text-hi);background:var(--hover)}
.es-collapse{cursor:pointer;color:var(--text-2);font-size:14px;margin-right:2px}
.es-collapse:hover{color:var(--accent)}
.es-mini{cursor:pointer;color:var(--text-2);font-size:12px;padding:2px 6px;border-radius:4px}
.es-mini:hover{background:var(--hover-btn);color:var(--text-hi)}
.es-qh>.es-mini:nth-last-child(1){margin-left:auto}
.es-edw{position:relative;display:flex;min-height:70px}
.es-edw>.es-ed{flex:1}
.es-rh>.btn{padding:2px 8px;font-size:11.5px;margin-right:8px}
.es-fieldpop{position:absolute;z-index:40;min-width:180px;max-width:320px;max-height:240px;overflow:auto;background:var(--bg-4);border:1px solid var(--line-3);border-radius:6px;box-shadow:0 10px 30px var(--shadow)}
.es-fp-it{display:flex;justify-content:space-between;gap:12px;padding:5px 10px;cursor:pointer;font-size:12.5px}
.es-fp-it.on{background:var(--sel)}
.es-fp-it .d{font-size:11px}
.es-mirror{position:absolute;visibility:hidden;left:0;top:0;overflow:hidden;box-sizing:border-box}
'''
if '/* es v10:' not in s:
    io.open(p, 'w', encoding='utf8').write(s + css)
print('ok')
