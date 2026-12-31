<script setup lang="ts">
/**
 * TextContextMenu — 文本类的全局右键菜单（兜底）。
 *
 * 为什么需要它：Electron 在 `Menu.setApplicationMenu(null)` 之后，**输入框里右键是空的**，
 * 剪切 / 粘贴只能靠快捷键。这不是“锦上添花”，是缺失的原生能力。
 *
 * 三条设计约束：
 *
 * 1. **已有菜单优先**。`ctxMenu`（详情模块）/ `plMenu`（歌单）/ `recMenu`（录音）
 *    各自 `@contextmenu.prevent`，我们只处理 `defaultPrevented === false` 的事件，
 *    所以它们的行为一个字节都不变，也不会出现“两个菜单叠在一起”。
 * 2. **能给什么看元素类型**，不看全局状态：
 *    输入框 → 剪切 / 复制 / 粘贴 / 全选；
 *    `[data-copy]` → 复制（有选区复制选区，无选区复制整条）+ 复制路径 + 资源管理器。
 * 3. **复制走 preload 的 Electron clipboard**，不用 `navigator.clipboard`：
 *    打包后是 `file://`，不是安全上下文，那个 API 直接是 undefined。
 *
 * 粘贴用 `document.execCommand('insertText')` 而不是直接改 `.value`：
 * 后者会清掉输入框的撤销栈，用户按 Ctrl+Z 会连同之前打的字一起没。
 */
import { onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../i18n';

const api = (window as any).api;

type Item = { key: string; label: string; sep?: boolean; run: () => void | Promise<void> };

const visible = ref(false);
const pos = ref({ x: 0, y: 0 });
const items = ref<Item[]>([]);

/** 当前右键命中的输入框（input / textarea / contenteditable） */
let editableEl: HTMLElement | null = null;

const MENU_W = 176;
const ITEM_H = 23;

function isInput(el: HTMLElement | null): el is HTMLInputElement | HTMLTextAreaElement {
  return !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA');
}

function editableOf(target: EventTarget | null): HTMLElement | null {
  const h = target as HTMLElement | null;
  if (!h || typeof h.closest !== 'function') return null;
  if (h.isContentEditable) return h;
  if (isInput(h)) return h;
  const hit = h.closest('input, textarea, [contenteditable="true"]') as HTMLElement | null;
  return hit ?? null;
}

/** 选区文本。input / textarea 的选区不在 DOM Selection 里，必须分开取 */
function selectionOf(el: HTMLElement | null): string {
  if (isInput(el)) {
    const s = el.selectionStart ?? 0;
    const e = el.selectionEnd ?? 0;
    return s === e ? '' : el.value.slice(s, e);
  }
  const sel = window.getSelection();
  if (!sel || sel.isCollapsed) return '';
  return sel.toString();
}

/** 写剪贴板。Electron 44 起是异步的，必须 await 才知道成不成 */
async function writeClipboard(text: string): Promise<boolean> {
  const v = String(text ?? '');
  if (!v) return false;
  try {
    return (await api?.clipboard?.writeText?.(v)) !== false;
  } catch {
    return false;
  }
}

async function doCopy(text: string) {
  if (text) await writeClipboard(text);
}

async function doCut(el: HTMLElement) {
  const sel = selectionOf(el);
  if (!sel) return;
  // 先确认复制成功再删：写失败还删掉，用户就丢内容了
  if (!(await writeClipboard(sel))) return;
  el.focus();
  if (isInput(el)) {
    const s = el.selectionStart ?? 0;
    const e = el.selectionEnd ?? 0;
    el.setSelectionRange(s, e);
  }
  // 走 execCommand 才有撤销栈；直接删字符会让 Ctrl+Z 失效
  document.execCommand('insertText', false, '');
}

async function doPaste(el: HTMLElement) {
  // 先把光标位置记下来：await 期间焦点可能被别的窗口抢走
  const focusPos = isInput(el)
    ? { s: el.selectionStart ?? el.value.length, e: el.selectionEnd ?? el.value.length }
    : null;

  let text = '';
  try {
    text = String((await api?.clipboard?.readText?.()) ?? '');
  } catch {
    return;
  }
  if (!text) return;

  el.focus();
  if (isInput(el) && focusPos) el.setSelectionRange(focusPos.s, focusPos.e);

  const ok = document.execCommand('insertText', false, text);
  if (!ok && isInput(el)) {
    // 极少数情况下 execCommand 被禁用：退回直接改值，并补一次 input 事件让 v-model 跟上
    const s = el.selectionStart ?? el.value.length;
    const e = el.selectionEnd ?? s;
    el.value = el.value.slice(0, s) + text + el.value.slice(e);
    el.setSelectionRange(s + text.length, s + text.length);
    el.dispatchEvent(new Event('input', { bubbles: true }));
  }
}

function doSelectAll(el: HTMLElement) {
  el.focus();
  if (isInput(el)) {
    el.select();
    return;
  }
  const range = document.createRange();
  range.selectNodeContents(el);
  const sel = window.getSelection();
  sel?.removeAllRanges();
  sel?.addRange(range);
}

function buildMenu(target: EventTarget | null): Item[] {
  editableEl = null;
  const el = target as HTMLElement | null;
  const input = editableOf(el);

  if (input) {
    editableEl = input;
    const hasSel = !!selectionOf(input);
    return [
      // 没选中时剪切 / 复制没有对象，直接禁用掉比点了没反应更清楚
      { key: 'cut', label: t('textMenu.cut'), run: () => doCut(input) },
      { key: 'copy', label: t('textMenu.copy'), run: () => doCopy(selectionOf(input)) },
      { key: 'paste', label: t('textMenu.paste'), run: () => doPaste(input) },
      { key: 'all', label: t('textMenu.selectAll'), sep: true, run: () => doSelectAll(input) },
    ].filter((it) => !(it.key === 'cut' || it.key === 'copy') || hasSel) as Item[];
  }

  const holder = el?.closest?.('[data-copy]') as HTMLElement | null;
  if (!holder) return [];

  const full = String(holder.getAttribute('data-copy') ?? '');
  const reveal = String(holder.getAttribute('data-reveal') ?? '');
  const selected = selectionOf(el);
  const list: Item[] = [];

  // 有选区就复制选区 —— 这是用户「只想拿一段路径」的入口
  if (selected) {
    list.push({ key: 'copySel', label: t('textMenu.copy'), run: () => doCopy(selected) });
    list.push({ key: 'copyPath', label: t('textMenu.copyPath'), run: () => doCopy(full) });
  } else if (full) {
    list.push({ key: 'copyPath', label: t('textMenu.copy'), run: () => doCopy(full) });
  }

  if (reveal) {
    list.push({
      key: 'reveal',
      label: t('textMenu.showInFolder'),
      sep: list.length > 0,
      run: () => api?.showItem?.(reveal),
    });
  }
  return list;
}

function close() {
  visible.value = false;
  items.value = [];
  editableEl = null;
}

async function pick(it: Item) {
  close();
  try {
    await it.run();
  } catch (err) {
    console.warn('[text-menu]', err);
  }
}

function onContextMenu(ev: MouseEvent) {
  // 场景自己的菜单已经处理过：完全让路
  if (ev.defaultPrevented) return;
  const list = buildMenu(ev.target);
  if (!list.length) return;
  ev.preventDefault();
  items.value = list;
  const h = list.length * ITEM_H + 10;
  pos.value = {
    x: Math.max(4, Math.min(ev.clientX, window.innerWidth - MENU_W - 4)),
    y: Math.max(4, Math.min(ev.clientY, window.innerHeight - h - 4)),
  };
  visible.value = true;
}

function onPointerDown(ev: PointerEvent) {
  if (!visible.value) return;
  const t2 = ev.target as HTMLElement | null;
  if (t2?.closest?.('.tcm')) return;
  close();
}

function onKey(ev: KeyboardEvent) {
  if (visible.value && ev.key === 'Escape') {
    ev.preventDefault();
    close();
  }
}

function onScrollAny() {
  if (visible.value) close();
}

onMounted(() => {
  window.addEventListener('contextmenu', onContextMenu);
  window.addEventListener('pointerdown', onPointerDown, true);
  window.addEventListener('keydown', onKey, true);
  window.addEventListener('wheel', onScrollAny, true);
  window.addEventListener('blur', onScrollAny);
});

onBeforeUnmount(() => {
  window.removeEventListener('contextmenu', onContextMenu);
  window.removeEventListener('pointerdown', onPointerDown, true);
  window.removeEventListener('keydown', onKey, true);
  window.removeEventListener('wheel', onScrollAny, true);
  window.removeEventListener('blur', onScrollAny);
});
</script>

<template>
  <!-- 挂到 body：`.shell` 里任何 transform / overflow 都会让 fixed 定位偏掉 -->
  <Teleport to="body">
    <div
      v-if="visible"
      class="tcm"
      :style="{ left: pos.x + 'px', top: pos.y + 'px' }"
      @contextmenu.prevent.stop
    >
      <template v-for="(it, i) in items" :key="it.key + i">
        <div v-if="it.sep" class="tcm-sep" />
        <button class="tcm-item" @click="pick(it)">{{ it.label }}</button>
      </template>
    </div>
  </Teleport>
</template>

<style scoped>
.tcm {
  position: fixed;
  z-index: 92;
  min-width: 176px;
  padding: 4px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: 4px;
  box-shadow: var(--shadow);
  user-select: none;
}
.tcm-item {
  display: flex;
  align-items: center;
  width: 100%;
  height: 22px;
  padding: 0 8px;
  font-size: calc(11.5px * var(--pf, 1));
  color: var(--text);
  text-align: left;
  border-radius: 3px;
}
.tcm-item:hover {
  background: var(--sel-bg);
}
.tcm-sep {
  height: 1px;
  margin: 4px 2px;
  background: var(--line);
}
</style>
