import test from 'node:test';
import assert from 'node:assert/strict';
import {
  MIN_THUMB,
  normalizeScrollbar,
  scrollForThumbDelta,
  scrollbarHotPx,
  scrollbarMs,
  scrollbarScale,
  scrollbarThin,
  scrollbarVisible,
  thumbMetrics,
  thumbOffset,
} from '../src/shared/scrollbar.js';
import { FACTORY_DEFAULTS } from '../src/shared/factory-defaults.js';

/**
 * 出厂默认值不写死在这里：它在 `src/shared/factory-defaults.js`，选项页末尾的按钮
 * 会把它改掉。测试硬编码 200/300 的那一版，在默认值改成 180 之后就一直红着，
 * 但测试本身没做错事 —— 错的是「把可改的值抄了一份进测试」。
 */
const SB = FACTORY_DEFAULTS.scrollbar;

test('内容比视口短：不画条（1px 容差内也算短）', () => {
  assert.equal(thumbMetrics({ trackLen: 400, viewLen: 400, contentLen: 400 }), null);
  // 子像素布局常让 scrollHeight 大一点点，差 1px 就冒出一条不能动的条最恼人
  assert.equal(thumbMetrics({ trackLen: 400, viewLen: 400, contentLen: 401 }), null);
  // 差 2px 就该画条了，但滑块几乎撑满轨道（这才是「只多一点点」该有的样子）
  assert.equal(thumbMetrics({ trackLen: 400, viewLen: 400, contentLen: 402 })?.len, 398);
});

test('滑块长度按视口 / 内容比例，且不短于最小可拖长度', () => {
  const m = thumbMetrics({ trackLen: 400, viewLen: 200, contentLen: 400 });
  assert.equal(m?.len, 200);
  assert.equal(m?.maxOffset, 200);

  // 内容很长时按比例算出来的会非常短，夹到 24px 才抓得住
  const tiny = thumbMetrics({ trackLen: 400, viewLen: 100, contentLen: 10000 });
  assert.equal(tiny?.len, MIN_THUMB);
  assert.equal(tiny?.maxOffset, 400 - MIN_THUMB);
});

test('滑块永远不会比轨道长', () => {
  const m = thumbMetrics({ trackLen: 10, viewLen: 1000, contentLen: 2000 });
  assert.equal(m?.len, 10);
  assert.equal(m?.maxOffset, 0);
});

test('滚动位置换算：滚到底时滑块底边正好贴住轨道底边', () => {
  const m = thumbMetrics({ trackLen: 400, viewLen: 200, contentLen: 1000 });
  assert.ok(m);
  const maxScroll = 1000 - 200;
  assert.equal(thumbOffset(0, maxScroll, m.maxOffset), 0);
  assert.equal(thumbOffset(maxScroll, maxScroll, m.maxOffset), m.maxOffset);
  assert.equal(thumbOffset(maxScroll * 2, maxScroll, m.maxOffset), m.maxOffset, '越界要夹住');
  assert.equal(thumbOffset(-50, maxScroll, m.maxOffset), 0);
});

test('拖动换算：拖满整段滑块距离 = 滚满整段内容', () => {
  const m = thumbMetrics({ trackLen: 400, viewLen: 200, contentLen: 1000 });
  assert.ok(m);
  const maxScroll = 1000 - 200;
  // 拖到滑块可走距离的尽头，内容正好滚到底 —— 这两个量本来就不是 1:1
  assert.equal(scrollForThumbDelta(m.maxOffset, maxScroll, m.maxOffset), maxScroll);
  assert.equal(scrollForThumbDelta(0, maxScroll, m.maxOffset), 0);
  // 滑块不可动（内容刚好一屏）时，怎么拖都不滚
  assert.equal(scrollForThumbDelta(30, 500, 0), 0);
});

test('偏移与拖动互为逆运算（同一位置来回换算不漂移）', () => {
  const m = thumbMetrics({ trackLen: 300, viewLen: 120, contentLen: 900 });
  assert.ok(m);
  const maxScroll = 900 - 120;
  for (const p of [0, 0.13, 0.5, 0.87, 1]) {
    const off = thumbOffset(maxScroll * p, maxScroll, m.maxOffset);
    // 允许 1px：thumbOffset 取整过
    assert.ok(Math.abs(scrollForThumbDelta(off, maxScroll, m.maxOffset) - maxScroll * p) <= 2);
  }
});

test('滚动条配置：缺省跟首次安装，坏 mode 回落到这份默认', () => {
  const dft = {
    mode: 'hidden',
    near: true,
    scroll: true,
    scale: SB.scale,
    thin: SB.thin,
    grow: true,
    leaveMs: SB.leaveMs,
    scrollMs: SB.scrollMs,
  };
  assert.deepEqual(normalizeScrollbar(undefined), dft);
  assert.deepEqual(normalizeScrollbar({ mode: 'nope', near: false }), { ...dft, near: false });
  assert.deepEqual(normalizeScrollbar({ mode: 'always', near: false, scroll: false }), {
    ...dft,
    mode: 'always',
    near: false,
    scroll: false,
  });
});

test('离开与滚动停留：毫秒取整，没写不等于马上消失', () => {
  assert.equal(scrollbarMs(350.4, 0, 3000), 350);
  assert.equal(normalizeScrollbar({ leaveMs: 9000 }).leaveMs, 3000);
  assert.equal(normalizeScrollbar({ leaveMs: -20 }).leaveMs, 0);
  assert.equal(normalizeScrollbar({ leaveMs: 'nope' }).leaveMs, SB.leaveMs);
  assert.equal(normalizeScrollbar({}).scrollMs, SB.scrollMs);
  assert.equal(normalizeScrollbar({ scrollMs: 0 }).scrollMs, 0);
  assert.equal(normalizeScrollbar({ scrollMs: 5001 }).scrollMs, 5000);
  assert.equal(normalizeScrollbar({ scrollMs: 1250.6 }).scrollMs, 1251);
});

test('变粗倍率：一位小数，和热区是同一个像素', () => {
  assert.equal(scrollbarScale(3.24), 3.2);
  assert.equal(scrollbarScale(3.26), 3.3);
  assert.equal(scrollbarScale(0.2), 1);
  assert.equal(scrollbarScale(99), 8);
  assert.equal(scrollbarScale('nope'), 5);
  assert.equal(scrollbarThin(4.6), 5);
  assert.equal(scrollbarThin(0), 1);
  assert.equal(scrollbarThin(99), 16);
  assert.equal(scrollbarHotPx(5, 5), 25);
  assert.equal(scrollbarHotPx(4, 3.2), 12.8);
  assert.equal(scrollbarHotPx(3, 3.2), 9.6);
  assert.equal(normalizeScrollbar({ scale: 3.24 }).scale, 3.2);
  assert.equal(normalizeScrollbar({ grow: false, scale: 3.2 }).grow, false);
  assert.equal(normalizeScrollbar({ grow: false, scale: 3.2 }).scale, 3.2);
  assert.equal(normalizeScrollbar({ grow: 'no' }).grow, true);
});

test('滚动条显隐：四种表现互不串', () => {
  const base = { hoveringPanel: false, nearEdge: false, scrolling: false };
  assert.equal(scrollbarVisible({ mode: 'always', near: false, scroll: false, ...base }), true);
  assert.equal(scrollbarVisible({ mode: 'never', near: true, scroll: true, ...base, hoveringPanel: true }), false);
  assert.equal(scrollbarVisible({ mode: 'panel', near: false, scroll: false, ...base }), false);
  assert.equal(scrollbarVisible({ mode: 'panel', near: false, scroll: false, ...base, hoveringPanel: true }), true);
  assert.equal(scrollbarVisible({ mode: 'hidden', near: true, scroll: false, ...base, nearEdge: true }), true);
  assert.equal(scrollbarVisible({ mode: 'hidden', near: false, scroll: true, ...base, scrolling: true }), true);
  assert.equal(scrollbarVisible({ mode: 'hidden', near: true, scroll: true, ...base }), false);
  // 靠近 / 滚动只在「默认隐藏」下生效，永远隐藏时两个勾选也不画
  assert.equal(scrollbarVisible({ mode: 'never', near: true, scroll: true, ...base, nearEdge: true, scrolling: true }), false);
});
