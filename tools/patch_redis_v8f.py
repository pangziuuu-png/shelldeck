import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
add = r'''
/* redis v8 fixes 4: header never clips buttons */
.det.rp-col>.rp-top{overflow:hidden}
.det.rp-col>.rp-top>span:last-child{margin-left:auto;flex:0 1 auto;min-width:0;overflow-x:auto;scrollbar-width:none}
.det.rp-col>.rp-top>span:last-child::-webkit-scrollbar{display:none}
'''
if '/* redis v8 fixes 4' not in s:
    io.open(p, 'w', encoding='utf8').write(s + add)
print('ok')
