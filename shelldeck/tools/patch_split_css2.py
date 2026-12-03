import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
marker = '/* resizable panes 2 */'
if marker not in s:
    s += r'''
/* resizable panes 2 */
.redis-pane>.det{display:flex!important;flex-direction:column}
.det-top{display:flex;flex-direction:column;min-height:0}
.det-top>.dbody{flex:1}
.redis-pane .cons{border-top:none}
.es-q{display:flex!important;flex-direction:column}
.es-q>.es-qh{flex:0 0 40px}.es-q>.es-qbar{flex:0 0 40px}
.es-q>.es-edw{flex:none;min-height:70px}
.es-q>.es-rh{flex:0 0 32px;border-top:none}
.es-q>.es-res{flex:1;min-height:0}
.es-hdrag{flex:0 0 5px;cursor:row-resize;position:relative;margin:-2px 0;z-index:3;touch-action:none}
.es-hdrag::after{content:'';position:absolute;left:0;right:0;top:2px;height:1px;background:var(--line)}
.es-hdrag:hover::after{background:var(--accent);height:3px;top:1px}
'''
    io.open(p, 'w', encoding='utf8').write(s)
print('ok')
