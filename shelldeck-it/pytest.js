const { pinyin } = require('../shelldeck/node_modules/pinyin-pro');
for (const s of ['某市智慧园区', '某区雪亮工程运维', 'liteaiss', '测试环境（备份）', '重庆银行', '长沙地铁 3 号线', 'A项目'])
  console.log(s, '->', pinyin(s, { pattern: 'first', toneType: 'none', type: 'array', nonZh: 'consecutive' }).join(''));
