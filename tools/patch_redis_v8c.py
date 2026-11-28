import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
add = r'''
/* redis v8 fixes */
.rp>.cons-in{display:flex!important;align-items:center;gap:8px!important;padding:0 10px!important;overflow:visible!important;background:var(--bg-term)}
.rp-col>.rp-top>span{white-space:nowrap;flex:none}
.rp-col>.rp-top>.k{flex:0 1 auto}
.rp-col>.rp-top>span[style*="margin-left: auto"]{flex:0 1 auto;min-width:0;overflow:hidden}
'''
if '/* redis v8 fixes */' not in s:
    io.open(p, 'w', encoding='utf8').write(s + add)
print('ok')
