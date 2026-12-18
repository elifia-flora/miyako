/**
 * `abs` 引用归拢成媒体路径根（shared/roots.js）。
 *
 * 这组测试守的是「别越权」：
 *   - 文件不存在的不建根（否则界面会出现一堆指向空气的“根已失效”）；
 *   - 已在根下 / 在 data/ 里的不重复建；
 *   - 不把 `C:\` 当根（等于没根）；
 *   - 目录太多时合并到共同祖先，而不是一路建到上限。
 */
import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  absDirsOf,
  clusterDirs,
  isFilesystemRoot,
  mergePaths,
  planRootsMigration,
} from '../src/shared/roots.js';

const WIN = { dataDir: 'C:/App/data', roots: [], foldCase: true };

/** 伪造 exists：给定存在的集合 */
function makeExists(set) {
  const s = new Set(set.map((p) => p.replace(/\\/g, '/')));
  return (p) => s.has(String(p).replace(/\\/g, '/'));
}

test('文件系统根：盘符与 UNC 共享根都不该当媒体路径根', () => {
  assert.equal(isFilesystemRoot('C:\\'), true);
  assert.equal(isFilesystemRoot('C:'), true);
  assert.equal(isFilesystemRoot('C:/'), true);
  assert.equal(isFilesystemRoot('\\\\server\\share'), true);
  assert.equal(isFilesystemRoot('\\\\server\\share\\'), true);
  // 有实际内容的不算
  assert.equal(isFilesystemRoot('C:\\Music'), false);
  assert.equal(isFilesystemRoot('\\\\server\\share\\Music'), false);
  assert.equal(isFilesystemRoot(''), false);
});

test('收集目录：只收存在的、不在根下的、去重', () => {
  const paths = [
    'C:/Music/a.flac',
    'C:/Music/b.flac', // 同目录，去重
    'C:/Music/gone.flac', // 不存在 → 不收
    'D:/Cubase/x.wav',
    'C:/App/data/audio/in-library.flac', // 在 data/ 里 → inData，不收
  ];
  const exists = makeExists([
    'C:/Music/a.flac',
    'C:/Music/b.flac',
    'D:/Cubase/x.wav',
    'C:/App/data/audio/in-library.flac',
  ]);
  const dirs = absDirsOf(paths, { ...WIN, exists });
  assert.deepEqual(dirs.sort(), ['C:/Music', 'D:/Cubase']);
});

test('收集目录：已在某个根下的不算 abs', () => {
  const roots = [{ id: 'r1', label: 'Music', path: 'C:/Music' }];
  const exists = makeExists(['C:/Music/sub/a.flac']);
  const dirs = absDirsOf(['C:/Music/sub/a.flac'], { ...WIN, roots, exists });
  assert.deepEqual(dirs, []);
});

test('聚簇：兄弟目录合并成父目录', () => {
  const dirs = [
    'C:/Music/Album1',
    'C:/Music/Album2',
    'C:/Music/Album3',
    'D:/Other',
  ];
  const out = clusterDirs(dirs, 2);
  assert.equal(out.length, 2);
  assert.ok(out.includes('C:/Music'));
  assert.ok(out.includes('D:/Other'));
});

test('聚簇：不合并到盘符根，合不动就保持多个', () => {
  const dirs = ['C:/A', 'D:/B', 'E:/C'];
  const out = clusterDirs(dirs, 1);
  // 三个都在不同盘、父目录都是盘符根 → 不许合并，宁可 3 个
  assert.equal(out.length, 3);
  assert.deepEqual(out.sort(), ['C:/A', 'D:/B', 'E:/C']);
});

test('聚簇：本来就不超上限时原样返回（只去重）', () => {
  const dirs = ['C:/Music/A', 'C:/Music/A', 'C:/Music/B'];
  const out = clusterDirs(dirs, 10);
  assert.equal(out.length, 2);
});

test('迁移计划：建根数量、id 稳定、只建存在的目录', () => {
  const paths = [
    'C:/Music/a.flac',
    'C:/Music/b.flac',
    'C:/Gone/x.flac',
  ];
  const exists = makeExists(['C:/Music/a.flac', 'C:/Music/b.flac']);
  const plan = planRootsMigration(paths, { ...WIN, exists });
  assert.equal(plan.roots.length, 1);
  assert.equal(plan.roots[0].path.replace(/\\/g, '/'), 'C:/Music');
  assert.equal(plan.roots[0].label, 'Music');
  assert.match(plan.roots[0].id, /^r-[a-z0-9]+$/);
});

test('迁移计划：已有根覆盖时不重复建', () => {
  const roots = [{ id: 'r1', label: 'Music', path: 'C:/Music' }];
  const exists = makeExists(['C:/Music/sub/a.flac']);
  const plan = planRootsMigration(['C:/Music/sub/a.flac'], { ...WIN, roots, exists });
  assert.equal(plan.roots.length, 0);
});

test('迁移计划：合不动时宁可多建几个根，也不让路径永远是 abs', () => {
  // 三个盘、父目录都是盘符根（不许当根）→ 聚簇合不动，只能各建一个
  const paths = ['C:/A/x.flac', 'D:/B/y.flac', 'E:/C/z.flac'];
  const plan = planRootsMigration(paths, { ...WIN, exists: makeExists(paths), maxRoots: 1 });
  assert.equal(plan.roots.length, 3);
  assert.equal(plan.skippedByLimit, 0);
});

test('迁移计划：预算用尽（已到 MAX_AUTO_ROOTS）时一个都不建，并记账', () => {
  const roots = Array.from({ length: 100 }, (_, i) => ({ id: `r${i}`, label: `r${i}`, path: `Z:/r${i}` }));
  const plan = planRootsMigration(['C:/A/x.flac'], {
    ...WIN,
    roots,
    exists: makeExists(['C:/A/x.flac']),
  });
  assert.equal(plan.roots.length, 0);
  assert.equal(plan.skippedByLimit, 1);
});

test('合并路径：两组去重，空值丢掉', () => {
  const out = mergePaths(
    ['C:/a.flac', '', null, 'C:/b.flac'],
    [undefined, 'C:/a.flac', 'C:/c.flac']
  );
  assert.deepEqual(out, ['C:/a.flac', 'C:/b.flac', 'C:/c.flac']);
});
