import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { plainText, SessionLog } from '../sessionlog';

test('plainText strips colors, cursor moves and OSC markers', () => {
  assert.equal(plainText('\x1b[32mok\x1b[0m done'), 'ok done');
  // A prompt's trailing space is kept: the line hasn't ended, more input follows.
  assert.equal(plainText('\x1b]7;sd:/var/www\x07test@box:$ '), 'test@box:$ ');
  assert.equal(plainText('done   \nnext'), 'done\nnext');
  assert.equal(plainText('a\x1b[2K\x1b[1Gb'), 'ab');
  assert.equal(plainText('中文\r\n第二行'), '中文\n第二行');
});

test('plainText keeps only the final redraw of a progress line', () => {
  assert.equal(plainText('10%\r50%\r100%\n'), '100%\n');
});

test('SessionLog writes a readable UTF-8 file and survives split escapes', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-'));
  const log = new SessionLog(dir, 'app-01/prod:x', 'app-01  root@10.0.0.1:22');
  // An escape sequence split across two chunks must not leak into the log.
  log.write('before \x1b[3');
  log.write('1mred\x1b[0m after\n');
  log.note('已重新连接');
  log.close();
  assert.ok(!path.basename(log.file).includes('/') && !path.basename(log.file).includes(':'), 'unsafe chars replaced');
  const text = fs.readFileSync(log.file, 'utf8');
  assert.ok(text.startsWith('﻿# ShellDeck'), 'BOM + header');
  assert.ok(text.includes('before red after'), text);
  assert.ok(!text.includes('\x1b'), 'no raw escapes');
  assert.ok(text.includes('已重新连接') && text.includes('会话结束'));
});

test('SessionLog never overwrites an existing file', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sl-'));
  const a = new SessionLog(dir, 's', 'h');
  const b = new SessionLog(dir, 's', 'h');
  a.close();
  b.close();
  assert.notEqual(a.file, b.file);
});
