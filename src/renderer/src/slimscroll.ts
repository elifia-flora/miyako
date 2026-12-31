/**
 * 全应用的细滚动条（自绘）。
 *
 * 为什么不用系统的 `::-webkit-scrollbar`：Chromium **不对滚动条伪元素做 transition**，
 * `width` 一改就是硬跳，做不出「细细的一条，鼠标靠近平滑变粗」的手感。
 * 所以这里把原生条的**视觉**藏起来（只留它占的 10px 槽位，布局一点不动），
 * 在上面用 fixed 层画自己的条：
 *
 *   常态   视觉宽度在选项里（默认 4px）
 *   hover  热区和变粗后的宽度都是细条 × 倍率（默认 5，也就是 20px）。变粗可以关掉，热区仍在
 *
 * 懒挂载：不在启动时遍历整棵树，而是鼠标**第一次进入**某个可滚动容器时挂上去。
 * 滚轮必然伴随指针移动，所以不会有「滚了但没条」的情况；而弹窗、词表编辑器
 * 这些按需渲染出来的容器也能自动覆盖，不用维护一张选择器清单。
 */
import {
  defaultScrollbar,
  normalizeScrollbar,
  scrollbarHotPx,
  scrollForThumbDelta,
  thumbMetrics,
  thumbOffset,
} from '@shared/scrollbar.js';

/**
 * 热区宽度。变粗开着时，也是展开后的视觉宽度。
 * 细条宽度和倍率都在选项里（默认 4 × 5 = 20px）。
 */
let hot = scrollbarHotPx(4, 5);
/** 轨道两端留白：滑块到头时不贴死在圆角上 */
const PAD = 4;

type Axis = 'y' | 'x';

interface Bar {
  track: HTMLDivElement;
  thumb: HTMLDivElement;
  /** 轨道可用长度 */
  len: number;
  /** 滑块长度 */
  size: number;
  /** 滑块可走的距离 */
  maxOffset: number;
}

interface Inst {
  el: HTMLElement;
  v: Bar;
  h: Bar;
}

const insts = new Map<HTMLElement, Inst>();
let layer: HTMLDivElement | null = null;

function makeBar(): Bar {
  const track = document.createElement('div');
  track.className = 'slim-track';
  const thumb = document.createElement('div');
  thumb.className = 'slim-thumb';
  track.appendChild(thumb);
  return { track, thumb, len: 0, size: 0, maxOffset: 0 };
}

function ensureLayer(): HTMLDivElement {
  if (layer && layer.isConnected) return layer;
  layer = document.createElement('div');
  layer.id = 'slim-layer';
  document.body.appendChild(layer);
  return layer;
}

/**
 * 全屏遮罩开着的时候，遮罩**后面**的条要藏起来。
 * 自绘条在 z-index 9000，高于弹窗，留着会浮在弹窗边上。
 * 最上面那张遮罩自己的滚动区要留着，否则选项面板里永远看不见条。
 */
function underModal(el: HTMLElement): boolean {
  const masks = document.querySelectorAll('.modal-mask');
  if (!masks.length) return false;
  let top: Element = masks[0];
  let z = Number(getComputedStyle(top).zIndex) || 0;
  for (let i = 1; i < masks.length; i += 1) {
    const mz = Number(getComputedStyle(masks[i]).zIndex) || 0;
    if (mz >= z) {
      top = masks[i];
      z = mz;
    }
  }
  return !top.contains(el);
}

type SbPref = {
  mode: 'always' | 'panel' | 'hidden' | 'never';
  near: boolean;
  scroll: boolean;
  scale: number;
  thin: number;
  grow: boolean;
  leaveMs: number;
  scrollMs: number;
};
let pref: SbPref = defaultScrollbar();
let hotInst: Inst | null = null;
const flashTimers = new WeakMap<Inst, number>();
/** 悬停面板：指针已经离开，等 leaveMs 再收起。回来了就取消。 */
const leaveTimers = new WeakMap<Inst, number>();

function applyDataset() {
  const root = document.documentElement;
  root.dataset.sb = pref.mode;
  root.dataset.sbNear = pref.mode === 'hidden' && pref.near ? '1' : '0';
  root.dataset.sbGrow = pref.grow ? '1' : '0';
  hot = scrollbarHotPx(pref.thin, pref.scale);
  root.style.setProperty('--sb-thin', `${pref.thin}px`);
  root.style.setProperty('--sb-hot', `${hot}px`);
  root.style.setProperty('--sb-leave', `${pref.leaveMs}ms`);
}

function clearShown(inst: Inst) {
  inst.v.track.classList.remove('show');
  inst.h.track.classList.remove('show');
}

function markShown(inst: Inst) {
  inst.v.track.classList.add('show');
  inst.h.track.classList.add('show');
}

function clearLeave(inst: Inst) {
  const prev = leaveTimers.get(inst);
  if (prev) window.clearTimeout(prev);
  leaveTimers.delete(inst);
}

function clearHot() {
  if (!hotInst) return;
  clearLeave(hotInst);
  clearShown(hotInst);
  hotInst = null;
}

function setHot(inst: Inst) {
  clearLeave(inst);
  if (hotInst && hotInst !== inst) clearShown(hotInst);
  hotInst = inst;
  markShown(inst);
}

function dropLinger(inst: Inst) {
  inst.v.track.classList.remove('linger');
  inst.h.track.classList.remove('linger');
}

/** 靠近才显示：指针还在热区，或刚离开、还没到 leaveMs。 */
function markLinger(inst: Inst) {
  clearLeave(inst);
  inst.v.track.classList.add('linger');
  inst.h.track.classList.add('linger');
}

/** 变细动画时长，须与 tokens.css 里 width 的 200ms 相同。先变细，再淡出。 */
const SHRINK_MS = 200;

/**
 * 离开后再等多久才允许消失。
 * 变粗开着时要多等一次收缩：CSS 在 leaveMs 后才开始变细，200ms 后才细完。
 * 这段时间里条还在，圆角也一直是胶囊，不能和淡出叠在一起。
 */
function hideAfterThin() {
  return pref.leaveMs + (pref.grow ? SHRINK_MS : 0);
}

/** 离开热区后先变细，细完才去掉 .linger。变细本身由 CSS 的 --sb-leave 延迟。 */
function scheduleUnlinger(inst: Inst) {
  clearLeave(inst);
  const wait = hideAfterThin();
  if (wait <= 0) {
    dropLinger(inst);
    return;
  }
  leaveTimers.set(
    inst,
    window.setTimeout(() => {
      leaveTimers.delete(inst);
      dropLinger(inst);
    }, wait),
  );
}

/** 离开面板后先等变细，再收起。已经是细条时不再多等那 200ms。 */
function scheduleUnhot(inst: Inst) {
  clearLeave(inst);
  const wait = hideAfterThin();
  if (wait <= 0) {
    if (hotInst === inst) clearHot();
    return;
  }
  leaveTimers.set(
    inst,
    window.setTimeout(() => {
      leaveTimers.delete(inst);
      if (hotInst === inst) clearHot();
    }, wait),
  );
}

function ownsTrack(inst: Inst, node: Node | null): boolean {
  if (!node) return false;
  return inst.v.track.contains(node) || inst.h.track.contains(node);
}

function instOfTrack(node: EventTarget | null): Inst | null {
  if (!(node instanceof Node)) return null;
  for (const inst of insts.values()) {
    if (ownsTrack(inst, node)) return inst;
  }
  return null;
}

/** 滚动时露出来，停下 scrollMs（默认 0.8 秒）后再收 */
function flash(inst: Inst) {
  markShown(inst);
  const prev = flashTimers.get(inst);
  if (prev) window.clearTimeout(prev);
  flashTimers.set(
    inst,
    window.setTimeout(() => {
      if (hotInst === inst && pref.mode === 'panel') return;
      clearShown(inst);
    }, pref.scrollMs),
  );
}

function updateThumb(inst: Inst, axis: Axis) {
  const bar = axis === 'y' ? inst.v : inst.h;
  if (bar.track.style.display === 'none') return;
  const el = inst.el;
  const vertical = axis === 'y';
  const view = vertical ? el.clientHeight : el.clientWidth;
  const content = vertical ? el.scrollHeight : el.scrollWidth;
  const pos = thumbOffset(vertical ? el.scrollTop : el.scrollLeft, content - view, bar.maxOffset);
  if (vertical) bar.thumb.style.top = `${pos}px`;
  else bar.thumb.style.left = `${pos}px`;
}

/**
 * 量一遍容器，把条摆到它的右缘 / 下缘。
 *
 * 条是 `position: fixed` 的，所以每次都按**视口坐标**重算：容器滚动不影响它的位置
 * （滚动只改滑块偏移），但窗口缩放、面板拖动、侧栏收起都会让它移动。
 */
function layoutBar(inst: Inst, axis: Axis) {
  const el = inst.el;
  const bar = axis === 'y' ? inst.v : inst.h;
  const vertical = axis === 'y';

  if (!el.isConnected || pref.mode === 'never' || underModal(el)) {
    bar.track.style.display = 'none';
    return;
  }

  const rect = el.getBoundingClientRect();
  const view = vertical ? el.clientHeight : el.clientWidth;
  const content = vertical ? el.scrollHeight : el.scrollWidth;
  // 容器被隐藏 / 还没布局时量出来是 0，直接不画（display:none 的元素也走这条）
  if (!rect.width || !rect.height || (el as any).checkVisibility?.() === false) {
    bar.track.style.display = 'none';
    return;
  }

  const trackLen = Math.max(0, (vertical ? rect.height : rect.width) - PAD * 2);
  const m = thumbMetrics({ trackLen, viewLen: view, contentLen: content });
  if (!m) {
    bar.track.style.display = 'none';
    return;
  }

  bar.len = trackLen;
  bar.size = m.len;
  bar.maxOffset = m.maxOffset;
  bar.track.style.display = '';

  const t = bar.track.style;
  if (vertical) {
    t.top = `${Math.round(rect.top + PAD)}px`;
    t.left = `${Math.round(rect.right - hot)}px`;
    t.height = `${trackLen}px`;
    t.width = `${hot}px`;
    bar.thumb.style.height = `${m.len}px`;
  } else {
    t.top = `${Math.round(rect.bottom - hot)}px`;
    t.left = `${Math.round(rect.left + PAD)}px`;
    t.width = `${trackLen}px`;
    t.height = `${hot}px`;
    bar.thumb.style.width = `${m.len}px`;
  }
  updateThumb(inst, axis);
}

function bindBar(inst: Inst, axis: Axis) {
  const bar = axis === 'y' ? inst.v : inst.h;
  const el = inst.el;
  const vertical = axis === 'y';

  // 拖滑块
  bar.thumb.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    e.preventDefault();
    e.stopPropagation();
    const startPos = vertical ? e.clientY : e.clientX;
    const startScroll = vertical ? el.scrollTop : el.scrollLeft;
    const maxScroll = (vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth) || 0;
    const maxOffset = bar.maxOffset;

    bar.thumb.classList.add('on');
    try {
      bar.thumb.setPointerCapture(e.pointerId);
    } catch {
      /* 合成事件没有指针可捕获，靠下面的 window 监听兜底 */
    }

    const onMove = (ev: PointerEvent) => {
      const d = (vertical ? ev.clientY : ev.clientX) - startPos;
      const next = startScroll + scrollForThumbDelta(d, maxScroll, maxOffset);
      if (vertical) el.scrollTop = next;
      else el.scrollLeft = next;
    };
    const onUp = () => {
      bar.thumb.classList.remove('on');
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      window.removeEventListener('pointercancel', onUp);
    };
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('pointercancel', onUp);
  });

  // 点轨道空白 → 跳页（滑块自己会先吃掉事件，到这里的一定是空白处）
  bar.track.addEventListener('pointerdown', (e) => {
    if (e.button !== 0 || e.target !== bar.track) return;
    e.preventDefault();
    const r = bar.track.getBoundingClientRect();
    const p = Math.min(1, Math.max(0, vertical ? (e.clientY - r.top) / r.height : (e.clientX - r.left) / r.width));
    const maxScroll = (vertical ? el.scrollHeight - el.clientHeight : el.scrollWidth - el.clientWidth) || 0;
    if (vertical) el.scrollTop = p * maxScroll;
    else el.scrollLeft = p * maxScroll;
  });
}

function attach(el: HTMLElement): Inst | null {
  const hit = insts.get(el);
  if (hit) return hit;

  const host = ensureLayer();
  const v = makeBar();
  const h = makeBar();
  v.track.classList.add('slim-track-v');
  h.track.classList.add('slim-track-h');
  host.append(v.track, h.track);

  const inst: Inst = { el, v, h };
  insts.set(el, inst);
  /*
   * 宽度/高度**不要**写成内联样式：内联的优先级高于 `:hover` 规则，
   * 一写死就永远展不开（踩过：`:hover` 命中了、滑块还是 4px）。
   * 常态尺寸在 CSS 里（`.slim-track-v .slim-thumb { width: 4px }`），
   * 这里只负责「长度」这一半（滑块长度随内容比例变，必须内联）。
   */
  layoutBar(inst, 'y');
  layoutBar(inst, 'x');
  bindBar(inst, 'y');
  bindBar(inst, 'x');

  el.addEventListener('scroll', () => {
    updateThumb(inst, 'y');
    updateThumb(inst, 'x');
  }, { passive: true });

  if (typeof ResizeObserver !== 'undefined') {
    const ro = new ResizeObserver(() => {
      layoutBar(inst, 'y');
      layoutBar(inst, 'x');
    });
    ro.observe(el);
  }

  // 滚动条能不能拖，只看这一条：内容比视口长才需要
  return inst;
}

/** 从事件目标向上找最近的可滚动容器 */
function scrollerOf(node: EventTarget | null): HTMLElement | null {
  let el: Element | null = node instanceof Element ? node : null;
  while (el && el !== document.body) {
    if (el instanceof HTMLElement) {
      // 自己画出来的条不参与判断（否则会挂到条上）
      if (el.classList.contains('slim-track') || el.id === 'slim-layer') return null;
      const cs = getComputedStyle(el);
      const oy = cs.overflowY === 'auto' || cs.overflowY === 'scroll';
      const ox = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
      // 判定用「有没有真的溢出」，内容短就不挂（免得每个 div 都多两条隐藏的条）
      if (
        (oy && el.scrollHeight > el.clientHeight + 1) ||
        (ox && el.scrollWidth > el.clientWidth + 1)
      ) {
        return el;
      }
    }
    el = el.parentElement;
  }
  return null;
}

let lateTarget: EventTarget | null = null;
let tickTimer = 0;
let tickN = 0;
let scanTimer = 0;
let mo: MutationObserver | null = null;

function isScroller(el: HTMLElement): boolean {
  if (el.id === 'slim-layer' || el.classList.contains('slim-track') || el.classList.contains('slim-thumb')) return false;
  if (el.scrollHeight <= el.clientHeight + 1 && el.scrollWidth <= el.clientWidth + 1) return false;
  const cs = getComputedStyle(el);
  const oy = cs.overflowY === 'auto' || cs.overflowY === 'scroll';
  const ox = cs.overflowX === 'auto' || cs.overflowX === 'scroll';
  return (oy && el.scrollHeight > el.clientHeight + 1) || (ox && el.scrollWidth > el.clientWidth + 1);
}

/** 永远展示不能等鼠标进来才挂条。先用尺寸筛，只有真的溢出才读样式。 */
function scanAll() {
  if (pref.mode !== 'always' || !document.body) return;
  const nodes = document.body.getElementsByTagName('*');
  const n = Math.min(nodes.length, 12000);
  for (let i = 0; i < n; i += 1) {
    const el = nodes[i];
    if (el instanceof HTMLElement && isScroller(el)) attach(el);
  }
}

function scheduleScan() {
  if (pref.mode !== 'always') return;
  if (scanTimer) return;
  scanTimer = window.setTimeout(() => {
    scanTimer = 0;
    scanAll();
  }, 80);
}

/** 选项或 config.json 改了显隐。每个窗口都走这里。 */
export function applyScrollbarPref(raw: unknown) {
  pref = normalizeScrollbar(raw);
  applyDataset();
  if (pref.mode !== 'panel') clearHot();
  if (pref.mode !== 'hidden' || !pref.scroll) {
    for (const inst of insts.values()) clearShown(inst);
  }
  if (pref.mode !== 'hidden' || !pref.near) {
    for (const inst of insts.values()) {
      clearLeave(inst);
      dropLinger(inst);
    }
  }
  if (pref.mode === 'always') scheduleScan();
  for (const inst of insts.values()) {
    layoutBar(inst, 'y');
    layoutBar(inst, 'x');
  }
}

export function installSlimScroll() {
  if (typeof window === 'undefined') return () => undefined;
  ensureLayer();
  applyScrollbarPref(defaultScrollbar());

  const api = (window as any).api;
  const offScrollbar = api?.config?.onScrollbar?.((next: unknown) => applyScrollbarPref(next));
  api?.config
    ?.get?.()
    .then((cfg: any) => applyScrollbarPref(cfg?.scrollbar))
    .catch(() => undefined);

  // 懒挂载：非「永远展示」时，鼠标进来再挂。永远展示另外靠 scan。
  document.addEventListener(
    'pointerover',
    (e) => {
      if (pref.mode === 'never') return;
      const via = instOfTrack(e.target);
      if (via && pref.mode === 'hidden' && pref.near) markLinger(via);
      if (pref.mode === 'panel' && via) {
        setHot(via);
        return;
      }
      if (e.target === lateTarget) return;
      lateTarget = e.target;
      const el = scrollerOf(e.target);
      if (!el) return;
      const inst = attach(el);
      if (inst && pref.mode === 'panel') setHot(inst);
    },
    { passive: true }
  );

  document.addEventListener(
    'pointerout',
    (e) => {
      if (pref.mode === 'hidden' && pref.near) {
        const via = instOfTrack(e.target);
        const rel = e.relatedTarget;
        if (via && !(rel instanceof Node && ownsTrack(via, rel))) scheduleUnlinger(via);
      }
      if (pref.mode !== 'panel' || !hotInst) return;
      const rel = e.relatedTarget;
      if (rel instanceof Node && (hotInst.el.contains(rel) || ownsTrack(hotInst, rel))) return;
      if (e.target instanceof Node && !hotInst.el.contains(e.target) && !ownsTrack(hotInst, e.target)) return;
      scheduleUnhot(hotInst);
    },
    { passive: true },
  );

  document.addEventListener(
    'scroll',
    (e) => {
      if (pref.mode !== 'hidden' || !pref.scroll) return;
      const el = e.target;
      if (!(el instanceof HTMLElement)) return;
      const inst = attach(el);
      if (inst) flash(inst);
    },
    true,
  );

  if (typeof MutationObserver !== 'undefined') {
    mo = new MutationObserver(() => scheduleScan());
    mo.observe(document.body, { childList: true, subtree: true });
  }
  scheduleScan();

  /**
   * 定时兜底（400ms）：容器**位移**（拖面板、收起侧栏、改窗口大小）不会触发
   * ResizeObserver（尺寸没变），而条是按视口坐标 fixed 的，不重算就会停在原地。
   * 顺带清理已经被移出文档的实例 —— 列表换视图时容器会整块重建。
   */
  tickTimer = window.setInterval(() => {
    for (const [el, inst] of insts) {
      if (!el.isConnected) {
        clearLeave(inst);
        const pendingFlash = flashTimers.get(inst);
        if (pendingFlash) window.clearTimeout(pendingFlash);
        flashTimers.delete(inst);
        inst.v.track.remove();
        inst.h.track.remove();
        insts.delete(el);
        continue;
      }
      layoutBar(inst, 'y');
      layoutBar(inst, 'x');
    }
    // 内容变长不一定有新节点（图片加载、行高变化）。永远展示时隔一会儿再扫一遍。
    if (pref.mode === 'always' && !document.hidden && ++tickN % 3 === 0) scanAll();
  }, 400);

  // 侧栏边缘把手（.edge-tab）在自绘条下面，而条的 z-index 是给弹窗/菜单用的（9000），
  // 不能为它降层。指针一进到把手的矩形里，就让条暂时不吃指针 —— 悬停、点击都落到把手上。
  // 只切 pointer-events，条的位置、尺寸、外观全都不动。
  const root = document.documentElement;
  const overEdgeTab = (x: number, y: number) => {
    for (const tab of document.querySelectorAll<HTMLElement>('.edge-tab')) {
      const r = tab.getBoundingClientRect();
      if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return true;
    }
    return false;
  };
  const onEdgeMove = (e: PointerEvent) => {
    const over = overEdgeTab(e.clientX, e.clientY) ? '1' : '0';
    if ((root.dataset.sbOverTab ?? '0') !== over) root.dataset.sbOverTab = over;
  };
  document.addEventListener('pointermove', onEdgeMove, { passive: true });

  window.addEventListener('resize', () => {
    scheduleScan();
    for (const inst of insts.values()) {
      layoutBar(inst, 'y');
      layoutBar(inst, 'x');
    }
  }, { passive: true });

  return () => {
    offScrollbar?.();
    document.removeEventListener('pointermove', onEdgeMove);
    delete root.dataset.sbOverTab;
    mo?.disconnect();
    if (scanTimer) window.clearTimeout(scanTimer);
    if (tickTimer) window.clearInterval(tickTimer);
    for (const inst of insts.values()) {
      clearLeave(inst);
      const pendingFlash = flashTimers.get(inst);
      if (pendingFlash) window.clearTimeout(pendingFlash);
      inst.v.track.remove();
      inst.h.track.remove();
    }
    insts.clear();
    layer?.remove();
    layer = null;
  };
}

/** 冒烟 / 调试用：当前挂了几个容器 */
export function slimScrollCount(): number {
  return insts.size;
}
