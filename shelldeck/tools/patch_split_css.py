import io

p = 'src/renderer/app.css'
s = io.open(p, encoding='utf8').read()
marker = '/* resizable panes */'
if marker not in s:
    s += r'''
/* resizable panes */
.term-pane2{display:flex;flex-direction:column;min-height:0;min-width:0}
.term-pane2 .tp-row{flex:1;min-height:0}
.term-pane2 .tp-left{min-width:0}
.term-pane2 .term-wrap{grid-row:auto}
.term-pane2 .sftp{grid-row:auto;grid-column:auto;border-left:none}
.term-pane2 .queue{grid-row:auto;grid-column:auto;border-top:none}
.term-pane2.no-sftp .tp-row>.sd-split,.term-pane2.no-sftp .sftp{display:none}
.term-pane2.in-cell .tp-left>.sd-split,.term-pane2.in-cell .queue{display:none}
.term-pane2.in-cell{height:100%}
.redis-pane{display:flex!important}
.redis-pane>.keys{border-right:none}
.kafka-pane,.es-pane,.zk-pane,.nacos-pane{display:flex!important}
.kafka-pane>.kf-side,.es-pane>.kf-side,.zk-pane>.zk-tree,.nacos-pane>.nc-left{border-right:none}
.es-work,.zk-work{display:flex!important;min-height:0;min-width:0}
.es-work>.es-q{border-left:none}
.zk-work>.zk-right{border-left:none}
.nc-left{display:flex!important;flex-direction:column}
.nc-left>.nc-side{flex:none}
.nc-left>.nc-list{flex:1;min-height:0}
'''
    # The narrow-window @media rules used grid templates; with flex rows they would
    # fight the draggable sizes, so drop them.
    s = s.replace('@media (max-width:1500px){\n  .es-pane{grid-template-columns:210px minmax(0,1fr)}', '@media (max-width:1px){\n  .es-pane{grid-template-columns:210px minmax(0,1fr)}')
    io.open(p, 'w', encoding='utf8').write(s)
print('ok')
