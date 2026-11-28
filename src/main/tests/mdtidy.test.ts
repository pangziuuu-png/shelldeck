import test from 'node:test';
import assert from 'node:assert/strict';
import { tidy, formatTable, tsvToTable, textWidth, splitRow, summarize, countText } from '../mdtidy';

test('textWidth: CJK counts 2', () => {
  assert.equal(textWidth('生产'), 4);
  assert.equal(textWidth('ab'), 2);
  assert.equal(textWidth('IP 地址'), 7);
});

test('formatTable aligns mixed Chinese / ASCII columns', () => {
  const t = formatTable(['|环境|地址|说明|', '|-|-|-|', '|生产|172.16.28.54|只读|', '|测试|10.255.60.221||']);
  assert.deepEqual(t, [
    '| 环境 | 地址          | 说明 |',
    '| ---- | ------------- | ---- |',
    '| 生产 | 172.16.28.54  | 只读 |',
    '| 测试 | 10.255.60.221 |      |',
  ]);
  // every row has the same display width
  assert.equal(new Set(t.map(textWidth)).size, 1);
});

test('formatTable keeps alignment markers and pads short rows', () => {
  const t = formatTable(['a | b | c', ':-- | :-: | --:', '1 | 2']);
  assert.equal(t[1], '| :-- | :-: | --: |');
  assert.equal(t[2], '| 1   |  2  |     |');
});

test('splitRow: escaped pipes and pipes in code stay in the cell', () => {
  assert.deepEqual(splitRow('| a \\| b | `x|y` | c |'), ['a \\| b', '`x|y`', 'c']);
});

test('tidy: the design example', () => {
  const src = '|环境|地址|说明|\n|-|-|-|\n|生产|172.16.28.54|只读|\n|测试|10.255.60.221||\n* 备份数据库\n+ 上传安装包\n\n\n\n##步骤\n';
  const r = tidy(src);
  assert.equal(r.text, '| 环境 | 地址          | 说明 |\n| ---- | ------------- | ---- |\n| 生产 | 172.16.28.54  | 只读 |\n| 测试 | 10.255.60.221 |      |\n\n- 备份数据库\n- 上传安装包\n\n## 步骤\n');
  const s = summarize(r.changes).join(' / ');
  assert.match(s, /表格/); assert.match(s, /列表/); assert.match(s, /标题/); assert.match(s, /空行/);
});

test('tidy: never touches code blocks; closes an open fence', () => {
  const src = '```bash\n*  not a list   \n##not heading\n```\n\n```\nopen';
  const r = tidy(src);
  assert.ok(r.text.startsWith('```bash\n*  not a list   \n##not heading\n```'));
  assert.ok(r.text.endsWith('```\nopen\n```\n'));
  assert.ok(r.changes.some((c) => c.kind === 'fence'));
});

test('tidy: keeps hard breaks, #123 and shebang, *** rule, idempotent', () => {
  const src = '第一行  \n第二行\n\n#123 是工单号\n\n***\n';
  const r = tidy(src);
  assert.equal(r.text, src);
  assert.equal(r.changes.length, 0);
  const once = tidy('* a\n+ b\n|x|y|\n|-|-|\n|1|2|\n').text;
  assert.equal(tidy(once).text, once);
  assert.equal(tidy(once).changes.length, 0);
});

test('tsvToTable: Excel paste becomes a table; plain text does not', () => {
  const r = tsvToTable('环境\t地址\t说明\n生产\t172.16.28.54\t只读\n测试\t10.255.60.221\t\n');
  assert.ok(r);
  assert.equal(r!.rows, 3); assert.equal(r!.cols, 3);
  assert.equal(r!.md.split('\n')[0], '| 环境 | 地址          | 说明 |');
  assert.equal(tsvToTable('just\ttext'), null);         // one row
  assert.equal(tsvToTable('a\tb\nc'), null);             // ragged
  assert.equal(tsvToTable('hello\nworld'), null);        // no tabs
  assert.match(tsvToTable('a\tb\nx|y\tz')!.md, /x\\\|y/); // pipes escaped
});

test('countText', () => {
  assert.deepEqual(countText('# 部署说明\n\nhello world'), { chars: 6, lines: 3 });
});
