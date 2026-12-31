/**
 * 路径显示形态（shared/paths.js）。
 *
 * 这组测试守的是两件事：
 *   1. 存储形式不变 —— 函数只做「读出来给人看」的转换，不能反过来影响判重；
 *   2. 边界不破 —— 盘符根不重复加斜杠、UNC 不被拆、URL 不被改。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import { displayDir, displayPath, isUrl } from '../src/shared/paths.js';

test('URL 判定：scheme:// 才算，本地路径的单个冒号不算', () => {
  assert.equal(isUrl('https://example.com/a?b=1'), true);
  assert.equal(isUrl('http://example.com'), true);
  assert.equal(isUrl('file:///C:/a.flac'), true);
  assert.equal(isUrl('  https://example.com  '), true);
  // 这些是本地路径，不是 URL
  assert.equal(isUrl('C:\\Users\\a'), false);
  assert.equal(isUrl('C:/Users/a'), false);
  assert.equal(isUrl('\\\\server\\share'), false);
  assert.equal(isUrl('/home/user'), false);
  assert.equal(isUrl(''), false);
  assert.equal(isUrl(null), false);
  assert.equal(isUrl(undefined), false);
});

test('displayPath：Windows 上本地路径统一反斜杠', () => {
  const win = { platform: 'win32' };
  assert.equal(displayPath('C:/Users/Administrator/Music', win), 'C:\\Users\\Administrator\\Music');
  assert.equal(displayPath('C:\\Users\\a', win), 'C:\\Users\\a');
  // 混合斜杠也要收敛
  assert.equal(displayPath('C:/Users\\a/b', win), 'C:\\Users\\a\\b');
  // 盘符根
  assert.equal(displayPath('C:/', win), 'C:\\');
  // UNC 开头的双反斜杠不能被压成一个
  assert.equal(displayPath('//server/share/x', win), '\\\\server\\share\\x');
  assert.equal(displayPath('\\\\server\\share\\x', win), '\\\\server\\share\\x');
});

test('displayPath：网络链接原样，非 Windows 原样', () => {
  const win = { platform: 'win32' };
  assert.equal(displayPath('https://example.com/a/b', win), 'https://example.com/a/b');
  assert.equal(displayPath('file:///C:/a/b.flac', win), 'file:///C:/a/b.flac');

  const mac = { platform: 'darwin' };
  assert.equal(displayPath('C:/Users/a', mac), 'C:/Users/a');
  assert.equal(displayPath('/Users/a/Music', mac), '/Users/a/Music');
});

test('displayPath：盘符统一大写（历史导入把路径折成小写留下的）', () => {
  const win = { platform: 'win32' };
  assert.equal(displayPath('c:/users/a', win), 'C:\\users\\a');
  assert.equal(displayPath('h:\\music', win), 'H:\\music');
  // 已经是大小写混排的目录名不动，只动盘符那一个字母
  assert.equal(displayPath('c:/Users/Administrator/Music', win), 'C:\\Users\\Administrator\\Music');
});

test('displayPath：空值原样返回，不抛异常', () => {
  for (const v of ['', null, undefined]) {
    assert.equal(displayPath(v), v ?? '');
  }
});

test('displayDir：目录末尾补分隔符，盘符根不重复', () => {
  const win = { platform: 'win32' };
  assert.equal(displayDir('C:/Users/Administrator/Music', win), 'C:\\Users\\Administrator\\Music\\');
  assert.equal(displayDir('C:\\Users\\Administrator\\Music', win), 'C:\\Users\\Administrator\\Music\\');
  // 已经带尾斜杠的不要加成两个
  assert.equal(displayDir('C:/Users/Music/', win), 'C:\\Users\\Music\\');
  // 盘符根：已经是 `C:\`
  assert.equal(displayDir('C:/', win), 'C:\\');
  assert.equal(displayDir('C:', win), 'C:\\');
  // UNC：加在末尾，不动开头
  assert.equal(displayDir('//server/share', win), '\\\\server\\share\\');
});

test('displayDir：URL 不补分隔符，POSIX 用正斜杠', () => {
  assert.equal(displayDir('https://example.com/a', { platform: 'win32' }), 'https://example.com/a');
  assert.equal(displayDir('/home/user/Music', { platform: 'linux' }), '/home/user/Music/');
  assert.equal(displayDir('/', { platform: 'linux' }), '/');
  assert.equal(displayDir('/home/user/Music/', { platform: 'linux' }), '/home/user/Music/');
});
