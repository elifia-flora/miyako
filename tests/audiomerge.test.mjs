import assert from 'node:assert/strict';
import test from 'node:test';

import {
  compareQuality,
  extOf,
  mergeKeyOf,
  normalizeTrackPolicy,
  pickBest,
  policyOf,
  qualityLabel,
  qualityOf,
} from '../src/shared/audiomerge.js';

/* ---------------- 合并键 ---------------- */

test('合并键：同目录同名不同格式算一组', () => {
  const a = mergeKeyOf('C:/Users/Administrator/Music/北村友香 - Darkeater Midir.flac');
  const b = mergeKeyOf('C:/Users/Administrator/Music/北村友香 - Darkeater Midir.mp3');
  assert.equal(a, b);
  assert.ok(a.startsWith('c:/users/administrator/music/'));
});

test('合并键：反斜杠与正斜杠写同一目录算同一组（库里两种都有）', () => {
  // 真实库里同一批文件有的存 `/`（早期导入的折叠键），有的存 `\`（path.resolve 之后）。
  // 不统一就是「同一个目录两个键」，合并永远不触发 —— 实测踩过。
  assert.equal(mergeKeyOf('C:\\Music\\a.flac'), mergeKeyOf('C:/Music/a.mp3'));
  assert.equal(mergeKeyOf('C:\\Music\\a.flac'), mergeKeyOf('C:\\Music\\a.mp3'));
  assert.equal(mergeKeyOf('C:/Music/a.flac'), mergeKeyOf('C:/Music/a.mp3'));
  // 目录末尾多一个分隔符也不该算出另一个键
  assert.equal(mergeKeyOf('C:/Music/Album/a.flac'), mergeKeyOf('C:/Music/Album/a.mp3'));
});

test('合并键：不同目录 / 不同文件名不合并', () => {
  assert.notEqual(mergeKeyOf('C:/A/x.flac'), mergeKeyOf('C:/B/x.mp3'));
  assert.notEqual(mergeKeyOf('C:/A/x.flac'), mergeKeyOf('C:/A/x (live).mp3'));
  assert.notEqual(mergeKeyOf('C:/A/x.flac'), mergeKeyOf('C:/A/y.flac'));
});

test('合并键：没有扩展名、空路径、只有目录都能安全返回', () => {
  assert.equal(mergeKeyOf(''), '');
  assert.equal(mergeKeyOf(null), '');
  assert.equal(extOf('C:/A/x'), '');
  assert.equal(extOf('C:/A/x.FLAC'), 'flac');
  assert.equal(extOf('C:/A/x.tar.gz'), 'gz');
  // 没有扩展名时，整段都当 stem
  assert.equal(mergeKeyOf('C:/A/x'), mergeKeyOf('C:/A/x.flac'));
});

/* ---------------- 音质比较 ---------------- */

test('音质：无损优先于有损，哪怕 mp3 文件更大', () => {
  // 3 分钟：flac 16/44.1 约 30MB? 不，无损约 30MB 太大；这里给「mp3 反而更大」的比例
  const flac = { format: 'flac', bits: 16, sampleRate: 44100, channels: 2, fileSize: 18_000_000, durationMs: 180_000 };
  const mp3 = { format: 'mp3', bits: 0, sampleRate: 44100, channels: 2, fileSize: 21_000_000, durationMs: 180_000 };
  assert.ok(compareQuality(flac, mp3) > 0);
  assert.ok(compareQuality(mp3, flac) < 0);
});

test('音质：同为无损时码率说话（24/96 > 16/44.1）', () => {
  const hires = { format: 'flac', bits: 24, sampleRate: 96000, channels: 2, fileSize: 60_000_000, durationMs: 180_000 };
  const cd = { format: 'flac', bits: 16, sampleRate: 44100, channels: 2, fileSize: 20_000_000, durationMs: 180_000 };
  assert.ok(compareQuality(hires, cd) > 0);
});

test('音质：同规格无损时保留体积小的那份（flac 优于 wav）', () => {
  // 16/44.1 的 flac 与 wav 解码出来是同一段 PCM；WAV 字节多不代表音质高
  const flac = { format: 'flac', bits: 16, sampleRate: 44100, channels: 2, fileSize: 20_000_000, durationMs: 180_000 };
  const wav = { format: 'wav', bits: 16, sampleRate: 44100, channels: 2, fileSize: 31_000_000, durationMs: 180_000 };
  assert.ok(compareQuality(flac, wav) > 0);
  assert.ok(compareQuality(wav, flac) < 0);
});

test('音质：同为有损时码率说话（320 > 128）', () => {
  const hi = { format: 'mp3', fileSize: 7_200_000, durationMs: 180_000 };
  const lo = { format: 'mp3', fileSize: 2_880_000, durationMs: 180_000 };
  assert.ok(compareQuality(hi, lo) > 0);
  assert.equal(qualityOf(hi).bps, 320000);
});

test('音质：时长读不出来时，无损还能从采样率×位深反推', () => {
  const q = qualityOf({ format: 'flac', bits: 16, sampleRate: 44100, channels: 2, durationMs: 0 });
  assert.equal(q.bps, 44100 * 16 * 2);
  // 有损读不出时长就只能认 0，不能瞎猜
  assert.equal(qualityOf({ format: 'mp3', durationMs: 0, fileSize: 7_000_000 }).bps, 0);
});

test('音质：坏输入不抛异常', () => {
  for (const v of [undefined, null, {}, { format: null }, { bits: -1, fileSize: 'x' }]) {
    assert.doesNotThrow(() => qualityOf(v));
    assert.doesNotThrow(() => compareQuality(v, v));
  }
});

test('挑最好的：空数组 -1，全不可比时先到先得', () => {
  assert.equal(pickBest([]), -1);
  assert.equal(pickBest(null), -1);
  const list = [
    { format: 'mp3', fileSize: 3_000_000, durationMs: 180_000 },
    { format: 'flac', fileSize: 20_000_000, durationMs: 180_000 },
    { format: 'mp3', fileSize: 7_000_000, durationMs: 180_000 },
  ];
  assert.equal(pickBest(list), 1);
  assert.equal(pickBest([{}, {}]), 0);
});

/* ---------------- 策略 ---------------- */

test('策略：单曲设置优先，缺省/坏值退回全局', () => {
  assert.equal(policyOf('highest', 'all'), 'highest');
  assert.equal(policyOf('all', 'highest'), 'all');
  assert.equal(policyOf(null, 'highest'), 'highest');
  assert.equal(policyOf(undefined, undefined), 'all');
  assert.equal(policyOf('nope', 'nope'), 'all');
  assert.equal(normalizeTrackPolicy('HIGHEST'), 'highest');
  assert.equal(normalizeTrackPolicy('other'), null);
  assert.equal(normalizeTrackPolicy(undefined), null);
});

/* ---------------- 标签 ---------------- */

test('音质标签：无损写位深/采样率，有损写码率', () => {
  assert.equal(
    qualityLabel({ format: 'flac', bits: 16, sampleRate: 44100, fileSize: 20_000_000, durationMs: 180_000 }),
    'FLAC 16/44.1k'
  );
  assert.equal(
    qualityLabel({ format: 'mp3', fileSize: 7_200_000, durationMs: 180_000 }),
    'MP3 320k'
  );
  assert.equal(qualityLabel({ format: 'ogg' }), 'OGG');
  assert.equal(qualityLabel({}), '');
});
