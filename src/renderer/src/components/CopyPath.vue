<script setup lang="ts">
/**
 * CopyPath — 一段路径 + 复制按钮。
 *
 * 交互分工（2026-12-08 定）：
 *   - **单击路径**只负责选中文字，不做任何复制。以前想过“点一下就复制”，
 *     但会和“想拖选一段 / 想点开这一项”撞车，误操作成本太高。
 *   - **要整条**点右侧按钮（显式命令，语义固定）。
 *   - **只要一部分**用拖选 + Ctrl+C，或拖选后右键 → 复制。
 *   - **右键**还能“在资源管理器中显示”（`data-reveal` 交给全局 TextContextMenu）。
 *
 * 按钮在有选区时**仍然复制整条**，并顺手清掉选区 —— 否则用户会以为复制的是选中的那段。
 */
import { computed, onBeforeUnmount, ref } from 'vue';
import { t } from '../i18n';
import { showDir, showPath } from '../paths';

const props = withDefaults(
  defineProps<{
    /** 存储里的原始路径（哪种斜杠都行） */
    path: string;
    /** dir = 目录：显示时末尾补分隔符；file = 文件 */
    kind?: 'dir' | 'file';
    /** 是否提供「在资源管理器中显示」 */
    reveal?: boolean;
  }>(),
  { kind: 'file', reveal: true }
);

const api = (window as any).api;

/** 提示文案：空 = 不显示；`plain` = 已复制；`all` = 已复制整条路径 */
const tip = ref<'' | 'plain' | 'all'>('');
let timer: ReturnType<typeof setTimeout> | null = null;

const shown = computed(() => (props.kind === 'dir' ? showDir(props.path) : showPath(props.path)));

function flash(kind: 'plain' | 'all') {
  tip.value = kind;
  if (timer) clearTimeout(timer);
  timer = setTimeout(() => {
    tip.value = '';
    timer = null;
  }, 1400);
}

async function copyAll() {
  const sel = window.getSelection();
  const hadSel = !!sel && !sel.isCollapsed;
  if (hadSel) sel?.removeAllRanges();
  // 先等写入真的成功再提示：剪贴板被别的程序锁住时 `writeText` 会返回 false，
  // 那时候弹「已复制」是在骗人
  let ok = false;
  try {
    ok = (await api?.clipboard?.writeText?.(shown.value)) !== false;
  } catch {
    ok = false;
  }
  if (ok) flash(hadSel ? 'all' : 'plain');
}

onBeforeUnmount(() => {
  if (timer) clearTimeout(timer);
});
</script>

<template>
  <span class="cp">
    <span
      class="cp-text"
      :data-copy="shown"
      :data-reveal="reveal ? path : ''"
      :title="shown"
      >{{ shown }}</span
    >
    <button class="cp-btn" type="button" :title="t('textMenu.copy')" @click.stop="copyAll">
      <svg
        viewBox="0 0 24 24"
        width="13"
        height="13"
        fill="none"
        stroke="currentColor"
        stroke-width="2.2"
        stroke-linecap="round"
        stroke-linejoin="round"
        aria-hidden="true"
      >
        <rect x="9" y="9" width="13" height="13" rx="2" />
        <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1" />
      </svg>
    </button>
    <span v-if="tip" class="cp-tip" aria-live="polite">
      {{ tip === 'all' ? t('textMenu.copiedAll') : t('textMenu.copied') }}
    </span>
  </span>
</template>

<style scoped>
.cp {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
}
/* 可选中：拖选一段路径走 Ctrl+C / 右键复制。单击不做任何动作 */
.cp-text {
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  cursor: text;
  user-select: text;
}
.cp-btn {
  flex: none;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 18px;
  height: 18px;
  border-radius: 3px;
  color: var(--text-faint);
}
.cp-btn:hover {
  color: var(--text);
  background: var(--surface-2);
}
.cp-tip {
  position: absolute;
  left: 0;
  top: -20px;
  padding: 1px 6px;
  font-size: calc(10px * var(--pf, 1));
  color: var(--bg);
  background: var(--text);
  border-radius: 3px;
  white-space: nowrap;
  pointer-events: none;
}
</style>
