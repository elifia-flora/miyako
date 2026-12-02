import { FACTORY_DEFAULTS } from './factory-defaults.js';

/**
 * 细滚动条的几何计算（纯函数，`node --test` 直接测）。
 *
 * 与 DOM 无关，所以「拖到底时滑块的底边是否正好贴住轨道底边」「内容比视口短时
 * 该不该画条」这类容易写错的地方都能离线验证 —— 这些错在界面上表现为
 * 「拖到底还差一截」或「空列表也有一条不能动的条」，光靠肉眼很难定性。
 */

/** 滑块最短长度：再短就抓不住了（12px 热区里至少留 24px 可拖） */
export const MIN_THUMB = 24;

/**
 * 算一根条上的滑块几何。
 *
 * @param {{ trackLen: number, viewLen: number, contentLen: number }} m
 *   `trackLen` 轨道可用长度（px，已扣掉两端内边距）
 *   `viewLen` 视口长度（`clientHeight` / `clientWidth`）
 *   `contentLen` 内容长度（`scrollHeight` / `scrollWidth`）
 * @returns {{ len: number, maxOffset: number } | null}
 *   不需要滚动时返回 `null`（调用方据此隐藏这根条）
 */
export function thumbMetrics({ trackLen, viewLen, contentLen }) {
  const track = Number(trackLen) || 0;
  const view = Number(viewLen) || 0;
  const content = Number(contentLen) || 0;
  // 1px 容差：子像素布局下 scrollHeight 常比 clientHeight 大一点点，
  // 不设容差的话每个列表都会凭空多出一条不能动的条。
  if (content <= view + 1 || track <= 0) return null;
  const len = Math.max(MIN_THUMB, Math.round((track * view) / content));
  // 内容极短视口极小的时候 len 可能超过 track（MIN_THUMB 撑的）：夹回去
  const clamped = Math.min(track, len);
  return { len: clamped, maxOffset: Math.max(0, track - clamped) };
}

/**
 * 滚动位置 → 滑块在轨道上的偏移。
 *
 * 走「比例」而不是「像素」：两者本来就不是线性同构的，
 * 直接拿 scrollTop 当偏移会在滚到底时差出 (content-view) - (track-len) 像素。
 */
export function thumbOffset(scrollPos, maxScroll, maxOffset) {
  const max = Number(maxScroll) || 0;
  if (max <= 0) return 0;
  const p = Math.min(1, Math.max(0, (Number(scrollPos) || 0) / max));
  return Math.round(p * (Number(maxOffset) || 0));
}

/**
 * 拖动滑块 N 像素 → 内容该滚多少。
 *
 * 是 `thumbOffset` 的逆运算，但**拖动必须走这条**：用比例反推，
 * 鼠标走 1px 滑块，内容走 `maxScroll / maxOffset` px，拖到底时才严丝合缝。
 */
export function scrollForThumbDelta(delta, maxScroll, maxOffset) {
  const max = Number(maxOffset) || 0;
  if (max <= 0) return 0;
  return ((Number(delta) || 0) / max) * (Number(maxScroll) || 0);
}

/** 选项里的四种表现。`hidden` 再由 near / scroll 两个开关决定什么时候露出来。 */
export const SCROLLBAR_MODES = ['always', 'panel', 'hidden', 'never'];
/** 细条默认宽度。选项里可改，1–16 px。变粗后的宽度和热区仍是它乘倍率。 */
export const SLIM_THUMB = FACTORY_DEFAULTS.scrollbar.thin;
export const SCROLLBAR_THIN_MIN = 1;
export const SCROLLBAR_THIN_MAX = 16;
export const SCROLLBAR_SCALE_MIN = 1;
export const SCROLLBAR_SCALE_MAX = 8;
/** 离开滚动条后再变细 / 再隐藏，最长 3000 毫秒。默认 0：和以前一样马上开始。 */
export const SCROLLBAR_LEAVE_MAX = 3000;
/** 「滚动时展示」停下后还留着，最长 5000 毫秒。默认 800，就是原来写死的那一档。 */
export const SCROLLBAR_SCROLL_MAX = 5000;

/**
 * 一位小数的倍率。坏值回默认 5（也就是现在的 20px）。
 * @returns {number}
 */
export function scrollbarScale(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return FACTORY_DEFAULTS.scrollbar.scale;
  const clamped = Math.min(SCROLLBAR_SCALE_MAX, Math.max(SCROLLBAR_SCALE_MIN, n));
  return Math.round(clamped * 10) / 10;
}

/** 细条宽度，整数像素。坏值回 4。 */
export function scrollbarThin(v) {
  const n = Number(v);
  if (!Number.isFinite(n)) return SLIM_THUMB;
  const clamped = Math.min(SCROLLBAR_THIN_MAX, Math.max(SCROLLBAR_THIN_MIN, n));
  return Math.round(clamped);
}

/** 热区宽度，也是变粗后的视觉宽度。关掉变粗时热区仍按这个数，只是条不再铺满。 */
export function scrollbarHotPx(thin, scale) {
  return Math.round(scrollbarThin(thin) * scrollbarScale(scale) * 10) / 10;
}

/**
 * 一段等待，单位毫秒，取整。
 * 坏值用 fallback，不把没写的项当成 0（0 是「马上」，和「没写」不是一回事）。
 * @param {unknown} v
 * @param {number} fallback
 * @param {number} max
 */
export function scrollbarMs(v, fallback, max) {
  const n = Number(v);
  if (!Number.isFinite(n)) return fallback;
  const clamped = Math.min(max, Math.max(0, n));
  return Math.round(clamped);
}

/** @returns {{ mode: 'always' | 'panel' | 'hidden' | 'never', near: boolean, scroll: boolean, scale: number, thin: number, grow: boolean, leaveMs: number, scrollMs: number }} */
export function defaultScrollbar() {
  const s = FACTORY_DEFAULTS.scrollbar;
  return {
    mode: s.mode,
    near: s.near,
    scroll: s.scroll,
    scale: s.scale,
    thin: s.thin,
    grow: s.grow,
    leaveMs: s.leaveMs,
    scrollMs: s.scrollMs,
  };
}

/**
 * 把 config.json 里的 `scrollbar` 收成一份完整配置。
 * 不认识的 mode 当「永远展示」；缺的布尔用默认值，不把用户没写的开关当成关掉。
 */
/** @returns {{ mode: 'always' | 'panel' | 'hidden' | 'never', near: boolean, scroll: boolean, scale: number, thin: number, grow: boolean, leaveMs: number, scrollMs: number }} */
export function normalizeScrollbar(v) {
  const d = defaultScrollbar();
  const src = v && typeof v === 'object' ? v : {};
  return {
    mode: SCROLLBAR_MODES.includes(src.mode) ? src.mode : d.mode,
    near: typeof src.near === 'boolean' ? src.near : d.near,
    scroll: typeof src.scroll === 'boolean' ? src.scroll : d.scroll,
    scale: scrollbarScale(src.scale === undefined ? d.scale : src.scale),
    thin: scrollbarThin(src.thin === undefined ? d.thin : src.thin),
    grow: typeof src.grow === 'boolean' ? src.grow : d.grow,
    leaveMs: scrollbarMs(src.leaveMs === undefined ? d.leaveMs : src.leaveMs, d.leaveMs, SCROLLBAR_LEAVE_MAX),
    scrollMs: scrollbarMs(src.scrollMs === undefined ? d.scrollMs : src.scrollMs, d.scrollMs, SCROLLBAR_SCROLL_MAX),
  };
}

/**
 * 这一刻滑块该不该看见。
 *
 * `hoveringPanel` 指针在这块可滚动区域里（含它自己的滑块）。
 * `nearEdge` 指针在滚动条热区里。
 * `scrolling` 正在滚，或刚停下的那一小段。
 */
export function scrollbarVisible({ mode, near, scroll, hoveringPanel, nearEdge, scrolling }) {
  if (mode === 'never') return false;
  if (mode === 'always') return true;
  if (mode === 'panel') return !!hoveringPanel;
  if (near && nearEdge) return true;
  if (scroll && scrolling) return true;
  return false;
}
