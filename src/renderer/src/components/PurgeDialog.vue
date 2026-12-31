<script setup lang="ts">
/**
 * PurgeDialog — 「你有没有比 Chromium 更懂它」式的破坏性确认。
 *
 * 和 `ConfirmDialog` 的区别：
 *
 * 1. **默认键是取消**（主题绿实心），危险键是红实心、放在右边。这些动作都不建议做，
 *    视觉权重就该压在「算了」上；`ConfirmDialog` 那种「红键左置」适合「你确实要删这条吗」，
 *    不适合「你不该动这个」。
 * 2. **允许长理由**：`ConfirmDialog` 只有一行 body，这里要摆 3 条、还要贴表情包。
 * 3. **失败要能显示**：`busy` / `error` 由调用方控制，弹窗不自己关 ——
 *    重建数据库要几秒，期间关掉弹窗会让人以为没反应。
 *
 * 焦点仍然给容器（沿用 ConfirmDialog 的约定）：回车不会误触红键，想清必须点。
 */
import { nextTick, onBeforeUnmount, onMounted, ref } from 'vue';
import { t } from '../i18n';
import memeUrl from '../../../../assets/meme_think_youre_smarter_than_chromium.webp';

const props = defineProps<{
  title: string;
  /** 警示句：一句话说清「为什么不建议」 */
  warn: string;
  /** 警示语气：`danger` 红（别做）、`warn` 橙（有条件才做） */
  warnTone?: 'danger' | 'warn';
  /** 普通字体列出的理由，逐条 */
  reasons: string[];
  /** 灰色收尾（占用多少、影响范围） */
  note?: string;
  /** 是否贴表情包（只有渲染缓存那一处有梗） */
  meme?: boolean;
  /** 危险键文案 */
  ok: string;
  busy?: boolean;
  /** 失败信息：显示在按钮上方，弹窗不关 */
  error?: string;
}>();
const emit = defineEmits<{ confirm: []; cancel: [] }>();

const boxEl = ref<HTMLElement | null>(null);

function onKey(ev: KeyboardEvent) {
  if (ev.key === 'Escape') {
    ev.preventDefault();
    ev.stopPropagation();
    if (!props.busy) emit('cancel');
    return;
  }
  const onButton = (ev.target as HTMLElement | null)?.tagName === 'BUTTON';
  if (!onButton && (ev.code === 'Space' || ev.key === 'Enter')) {
    ev.preventDefault();
    ev.stopPropagation();
  }
}

onMounted(() => {
  window.addEventListener('keydown', onKey, true);
  void nextTick(() => boxEl.value?.focus());
});
onBeforeUnmount(() => window.removeEventListener('keydown', onKey, true));
</script>

<template>
  <!-- 遮罩比 ConfirmDialog 淡：选项面板要一直看得见，用户得知道「没被关掉」 -->
  <div class="modal-mask" @click.self="!props.busy && emit('cancel')">
    <div ref="boxEl" class="modal" role="alertdialog" aria-modal="true" tabindex="-1">
      <h3>{{ props.title }}</h3>
      <p class="warn" :class="{ orange: props.warnTone === 'warn' }">{{ props.warn }}</p>
      <img v-if="props.meme" class="meme" :src="memeUrl" :alt="t('prefs.memeAlt')" />
      <ul class="reasons">
        <li v-for="(r, i) in props.reasons" :key="i">{{ r }}</li>
      </ul>
      <p v-if="props.note" class="note">{{ props.note }}</p>
      <p v-if="props.error" class="err">{{ props.error }}</p>
      <!-- 危险键在左、取消在右：和项目里 ConfirmDialog 的次序一致。
           用户习惯「取消在最右」，反着放会让人顺手点错右边那颗红的。 -->
      <div class="foot">
        <button class="chip danger" :disabled="props.busy" @click="emit('confirm')">
          {{ props.busy ? t('purge.working') : props.ok }}
        </button>
        <button class="chip accent" :disabled="props.busy" @click="emit('cancel')">
          {{ t('purge.cancel') }}
        </button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  /* 必须高于 #slim-layer（9000）与玻璃层（9500）：选项面板是浮层，弹窗得压在它上面，
     否则自绘滚动条会浮在弹窗上 */
  z-index: 9600;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.34);
}
.modal {
  width: 440px;
  max-height: 86vh;
  overflow: auto;
  padding: 16px 18px;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  box-shadow: var(--shadow);
}
.modal:focus { outline: none; }
.modal h3 {
  margin: 0 0 8px;
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
}
/* 警示句只管「结论」，理由用正文色 —— 满屏红等于没红。
   橙色那档用于「有条件才做」（如重建索引）：比红弱一档，但仍是同一类提示。 */
.warn {
  margin: 0 0 10px;
  font-size: 12px;
  font-weight: 500;
  line-height: 1.6;
  color: var(--danger);
}
.warn.orange { color: var(--warn); }
.meme {
  display: block;
  width: 100%;
  max-height: 200px;
  object-fit: contain;
  margin: 0 0 10px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--surface-2);
}
.reasons {
  margin: 0;
  padding-left: 18px;
  font-size: 11.5px;
  line-height: 1.75;
  color: var(--text-dim);
}
.reasons li { margin: 0 0 4px; }
.note {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--text-faint);
}
.err {
  margin: 10px 0 0;
  font-size: 11px;
  line-height: 1.6;
  color: var(--danger);
}
.foot {
  display: flex;
  justify-content: flex-end;
  gap: 6px;
  margin-top: 16px;
}
.chip {
  height: 26px;
  padding: 0 16px;
  font-size: 11.5px;
  color: var(--text-dim);
  border: 1px solid var(--line);
  border-radius: 3px;
  background: var(--surface-2);
}
.chip:hover { color: var(--text); border-color: var(--line-strong); }
.chip:disabled { opacity: 0.55; cursor: default; }
/* 取消 = 主色实心：视觉上的「推荐动作」是别动它 */
.chip.accent {
  color: #fff;
  background: var(--accent);
  border-color: var(--accent);
}
.chip.accent:hover:not(:disabled) { background: var(--accent-hi, var(--accent)); }
.chip.danger {
  color: #fff;
  background: var(--danger);
  border-color: var(--danger);
}
.chip.danger:hover:not(:disabled) { background: var(--danger-hi); border-color: var(--danger-hi); }
</style>
