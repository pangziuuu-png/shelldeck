import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
marker = '/* eszk-responsive */'
if marker not in s:
    s += '''
/* eszk-responsive */
.es-qbar .es-meth{flex:0 0 92px;width:92px}
.es-qbar input.in{flex:1 1 auto;width:auto;min-width:0}
.es-q{grid-template-rows:40px 40px minmax(120px,40%) 32px minmax(0,1fr)}
@media (max-width:1500px){
  .es-pane{grid-template-columns:210px minmax(0,1fr)}
  .es-work{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,46%) minmax(0,54%)}
  .es-q{border-left:none;border-top:1px solid var(--line);grid-template-rows:36px 38px minmax(70px,30%) 30px minmax(0,1fr)}
  .es-work .kf-main{padding:10px 14px;gap:8px}
  .es-work .kpi b{font-size:17px}
  .zk-pane{grid-template-columns:230px minmax(0,1fr)}
  .zk-work{grid-template-columns:minmax(0,1fr);grid-template-rows:minmax(0,1fr) auto}
  .zk-right{border-left:none;border-top:1px solid var(--line);display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);max-height:240px;overflow:auto}
  .zk-right .rh{grid-column:1 / -1}
  .zk-right .zk-out{grid-column:2;grid-row:2 / span 3;margin:8px 14px;max-height:180px}
  .zk-right .zk-hist{display:none}
  .zk-cols{grid-template-columns:minmax(0,1fr)}
  .zk-props{display:none}
}
'''
    io.open(p, 'w', encoding='utf8').write(s)
print('ok')
