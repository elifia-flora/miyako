import test from 'node:test';
import assert from 'node:assert/strict';

import {
  fileRefOf,
  isFileRef,
  normalizeLibraryRoots,
  resolveFileRef,
  sameFileRef,
} from '../src/shared/recording-ref.js';

const ROOTS = [
  { id: 'music', label: '音乐', path: 'C:/Users/Administrator/Music' },
  { id: 'cubase', label: 'Cubase', path: 'H:/Music Production/Cubase Projects' },
];

test('媒体路径根：坏条目与重复都丢掉，不抛异常', () => {
  const { roots, dropped } = normalizeLibraryRoots([
    { id: 'music', path: 'C:/Music' },
    { id: '', path: 'C:/Bad' },
    { path: 'C:/NoId' },
    { id: 'dup', path: 'C:/Music/' }, // 与第一条同路径（末尾斜杠归一后相同）
    { id: 'music', path: 'D:/Other' }, // id 撞车
    null,
    'nope',
  ]);
  assert.equal(roots.length, 1);
  assert.equal(roots[0].id, 'music');
  assert.equal(roots[0].path, 'C:/Music');
  assert.equal(dropped, 6);
});

test('媒体路径根：大小写不敏感平台把路径折叠后再判重', () => {
  const { roots, dropped } = normalizeLibraryRoots(
    [
      { id: 'a', path: 'C:/Music' },
      { id: 'b', path: 'c:/music' },
    ],
    { foldCase: true }
  );
  assert.equal(roots.length, 1);
  assert.equal(dropped, 1);
  // 判重折叠大小写，但存下来的路径要保留用户写的大小写
  assert.equal(roots[0].path, 'C:/Music');
});

test('描述引用：data/ 下的音频优先算「收录」，而不是某个根', () => {
  const ref = fileRefOf('C:/App/data/audio/灰ト祈リ.flac', { dataDir: 'C:/App/data', roots: ROOTS });
  assert.deepEqual(ref, { kind: 'inData', rel: 'audio/灰ト祈リ.flac' });
});

test('描述引用：多个根取最长前缀', () => {
  const ref = fileRefOf('H:/Music Production/Cubase Projects/foo/bar.wav', { dataDir: 'C:/App/data', roots: ROOTS });
  assert.deepEqual(ref, { kind: 'root', root: 'cubase', rel: 'foo/bar.wav' });
});

test('描述引用：反斜杠与大小写都能对上根', () => {
  const ref = fileRefOf('C:\\users\\administrator\\music\\GEMS COMPANY - 灰ト祈リ.flac', {
    dataDir: 'C:/App/data',
    roots: ROOTS,
    foldCase: true,
  });
  // 根的**匹配**折大小写，写下来的**相对路径**保留原始大小写 ——
  // 折过的 rel 到区分大小写的文件系统上就指不到了。
  assert.deepEqual(ref, { kind: 'root', root: 'music', rel: 'GEMS COMPANY - 灰ト祈リ.flac' });
});

test('描述引用：哪个根都不在就退绝对路径，并统一成正斜杠', () => {
  const ref = fileRefOf('D:\\Elsewhere\\x.flac', { dataDir: 'C:/App/data', roots: ROOTS });
  assert.equal(ref.kind, 'abs');
  assert.equal(ref.path, 'D:/Elsewhere/x.flac');
  assert.equal(isFileRef(ref), true);
});

test('还原引用：三种形态都能拼回去', () => {
  assert.deepEqual(
    resolveFileRef({ kind: 'root', root: 'cubase', rel: 'foo/bar.wav' }, { dataDir: 'C:/App/data', roots: ROOTS }),
    { path: 'H:/Music Production/Cubase Projects/foo/bar.wav', reason: 'ok' }
  );
  assert.deepEqual(
    resolveFileRef({ kind: 'inData', rel: 'audio/a.flac' }, { dataDir: 'C:/App/data', roots: [] }),
    { path: 'C:/App/data/audio/a.flac', reason: 'ok' }
  );
  assert.deepEqual(
    resolveFileRef({ kind: 'abs', path: 'D:/x.flac' }, { dataDir: '', roots: [] }),
    { path: 'D:/x.flac', reason: 'ok' }
  );
});

test('还原引用：根被删掉时说清楚是根没了，而不是文件没了', () => {
  assert.deepEqual(
    resolveFileRef({ kind: 'root', root: 'gone', rel: 'a.flac' }, { dataDir: 'C:/App/data', roots: ROOTS }),
    { path: null, reason: 'root-missing' }
  );
  assert.deepEqual(resolveFileRef(null, { dataDir: '', roots: [] }), { path: null, reason: 'bad-ref' });
  assert.deepEqual(resolveFileRef({ kind: 'nope' }, { dataDir: '', roots: [] }), { path: null, reason: 'bad-ref' });
});

test('引用判等：同根同相对路径算同一个，跨形态不算', () => {
  assert.equal(sameFileRef({ kind: 'root', root: 'music', rel: 'a/b.flac' }, { kind: 'root', root: 'music', rel: 'a/b.flac' }), true);
  assert.equal(sameFileRef({ kind: 'root', root: 'music', rel: 'a/b.flac' }, { kind: 'abs', path: 'C:/x.flac' }), false);
  assert.equal(sameFileRef(null, { kind: 'abs', path: 'C:/x.flac' }), false);
});
