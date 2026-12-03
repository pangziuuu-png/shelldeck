import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
marker = '/* sql v2 fixes */'
if marker not in s:
    s += r'''
/* sql v2 fixes */
.sq-sub.sq-tv{display:flex;flex-direction:column;height:100%}
.sq-tv>.sq-th,.sq-tv>.sq-filt,.sq-tv>.sq-foot{flex:none}
.sq-tv>.sq-grid,.sq-tv>.sq-alt{flex:1 1 0;min-height:0}
.sq-alt th,.sq-alt td{white-space:nowrap}
.sq-th{flex-wrap:nowrap}
.sq-th>.d{overflow:hidden;text-overflow:ellipsis;white-space:nowrap;min-width:0}
.sq-th>span:last-child{flex:none}
.sq-filt{flex-wrap:nowrap}
.sq-foot{flex-wrap:nowrap;overflow:hidden}
.sq-foot>span{white-space:nowrap}
'''
    io.open(p, 'w', encoding='utf8').write(s)
print('ok')
