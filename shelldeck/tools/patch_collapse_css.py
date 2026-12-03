import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
marker = '/* collapsible sidebar */'
if marker not in s:
    s += r'''
/* collapsible sidebar */
.body{transition:grid-template-columns .15s ease}
.body.side-collapsed{grid-template-columns:52px 0 minmax(0,1fr)!important}
.body.side-collapsed>.side{overflow:hidden;padding:0;border-right:none;visibility:hidden}
.rail .rail-collapse{font-size:15px;color:var(--text-3)}
.rail .rail-collapse:hover{color:var(--text-hi);background:var(--hover)}
.rail .rail-collapse.on{color:var(--accent);background:var(--accent-soft)}
'''
    io.open(p, 'w', encoding='utf8').write(s)
print('ok')
