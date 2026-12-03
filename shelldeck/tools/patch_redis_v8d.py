import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
add = r'''
/* redis v8 fixes 2 */
.ip{left:0!important;right:auto!important;max-width:calc(100vw - 80px)}
.det.rp-col>.rp-top{gap:6px}
.det.rp-col>.rp-top>.k{flex:1 1 60px;min-width:60px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.det.rp-col>.rp-top>span:last-child{flex:0 0 auto;display:flex;gap:6px}
.det.rp-col>.rp-top>span:last-child .btn{padding:3px 9px;font-size:12px}
.cons-info{grid-template-columns:repeat(auto-fill,minmax(300px,1fr))}
'''
if '/* redis v8 fixes 2 */' not in s:
    io.open(p, 'w', encoding='utf8').write(s + add)
print('ok')
