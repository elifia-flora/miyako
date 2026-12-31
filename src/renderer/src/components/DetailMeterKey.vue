<script setup lang="ts">
/**
 * 详情面板「拍号 / 速度 + 调性」小节。
 *
 * 拍号类型 ⓘ 的说明气泡（Teleport 到 body）和它的悬停 / 钉住状态仍在 App.vue 里 ——
 * 气泡坐标要相对整个窗口算，也要跟着全局 Esc / 点别处一起收。这里只把图标上的事件抛出去。
 */
import { inject } from 'vue';
import { t } from '../i18n';
import { DETAIL_EDIT, DETAIL_SECTIONS } from '../composables/detailContext';

defineProps<{
  detail: any;
  meterKind: null | { kindKey: string; ambiguous: boolean };
  tipPinned: boolean;
}>();

const emit = defineEmits<{
  'tip-open': [ev: Event];
  'tip-close': [];
  'tip-pin': [ev: Event];
}>();

const { showSection, showField } = inject(DETAIL_SECTIONS)!;
const {
  editField,
  editDraft,
  editSaving,
  editInputEl,
  startEdit,
  cancelEdit,
  commitOnEnter,
  commitOnBlur,
} = inject(DETAIL_EDIT)!;
</script>

<template>
  <div class="d-sec" v-if="showSection('meter') || showSection('key')">
    <div v-if="showField('meter', 'meter') || showField('meter', 'bpm')" class="d-row">
      <span class="k">{{
        showField('meter', 'meter') && showField('meter', 'bpm')
          ? t('detail.meterBpm')
          : showField('meter', 'meter')
            ? t('detail.meterOnly')
            : t('detail.bpmOnly')
      }}</span>
      <b class="num v">
        <template v-if="showField('meter', 'meter')">
          <input
            v-if="editField === 'meter'"
            ref="editInputEl"
            v-model="editDraft"
            class="edit-input meter"
            :placeholder="t('detail.editMeter')"
            :disabled="editSaving"
            @dblclick.stop
            @keydown.stop
            @keydown.enter.prevent="commitOnEnter"
            @keydown.esc.prevent="cancelEdit"
            @blur="commitOnBlur"
          />
          <span
            v-else
            class="editable meter-val"
            :class="{ untagged: !detail.meter }"
            :title="detail.meter ? t('detail.editMeter') : t('detail.untaggedMeterHint')"
            @dblclick.stop="startEdit('meter')"
            >{{ detail.meter ?? t('detail.untagged') }}</span
          >
        </template>
        <span v-if="showField('meter', 'meter') && showField('meter', 'bpm')" class="dot"> · </span>
        <template v-if="showField('meter', 'bpm')">
          <input
            v-if="editField === 'bpm'"
            ref="editInputEl"
            v-model="editDraft"
            class="edit-input bpm"
            :placeholder="t('detail.editBpm')"
            :disabled="editSaving"
            @dblclick.stop
            @keydown.stop
            @keydown.enter.prevent="commitOnEnter"
            @keydown.esc.prevent="cancelEdit"
            @blur="commitOnBlur"
          />
          <span
            v-else
            class="editable bpm-val"
            :class="{ untagged: detail.bpm == null }"
            :title="detail.bpm != null ? t('detail.editBpm') : t('detail.untaggedBpmHint')"
            @dblclick.stop="startEdit('bpm')"
            >{{ detail.bpm ?? t('detail.untagged') }}</span
          >
          <span class="dot"> BPM</span>
        </template>
        <!-- 拍号类型是算出来的（单/复/混合）。两套体系结论相反时挂 ⓘ：
             悬停立刻出说明，不走 title 的浏览器延迟 -->
        <template v-if="showField('meter', 'meter') && meterKind">
          <span class="dot"> · </span>
          <span class="mt-type" :class="{ amb: meterKind.ambiguous }">
            <span class="mt-kind">{{ t(meterKind.kindKey) }}</span>
            <!-- 圆圈 i 紧跟在文字右边（不是右上角的上标）。
                 悬停 / 聚焦 → 立刻出说明；鼠标移开 → 等 1s 再收（能挪进气泡里）；
                 点一下 → 钉住，再点 / 点别处 / Esc → 收起。
                 图形用 SVG 画而不是「border-radius 的 1px 圆环」：
                 11px 的 CSS 圆环在 125% 缩放下落在半像素上，边上一圈全是锯齿。 -->
            <span
              v-if="meterKind.ambiguous"
              class="mt-i"
              :class="{ pinned: tipPinned }"
              role="button"
              tabindex="0"
              @mouseenter="emit('tip-open', $event)"
              @mouseleave="emit('tip-close')"
              @focus="emit('tip-open', $event)"
              @blur="emit('tip-close')"
              @click.stop="emit('tip-pin', $event)"
            >
              <svg viewBox="0 0 13 13" width="13" height="13" aria-hidden="true">
                <circle cx="6.5" cy="6.5" r="5.4" fill="none" stroke="currentColor" stroke-width="1.45" />
                <rect x="5.85" y="3.1" width="1.3" height="1.4" rx="0.5" fill="currentColor" />
                <rect x="5.9" y="6.05" width="1.2" height="3.5" rx="0.6" fill="currentColor" />
              </svg>
            </span>
          </span>
        </template>
      </b>
    </div>
    <div v-if="showSection('key')" class="d-row">
      <span class="k">{{ t('detail.key') }}</span>
      <!-- 每个调名是一个整体：宁可整组换行，也不把 f natural minor 拆成 f / natural minor -->
      <b
        class="keys v"
        :class="{ empty: !detail.keys.length }"
        :title="t('detail.editKeys')"
        @dblclick.stop="startEdit('keys')"
      >
        <input
          v-if="editField === 'keys'"
          ref="editInputEl"
          v-model="editDraft"
          class="edit-input"
          :placeholder="t('detail.editKeys')"
          :disabled="editSaving"
          @dblclick.stop
          @keydown.stop
          @keydown.enter.prevent="commitOnEnter"
          @keydown.esc.prevent="cancelEdit"
          @blur="commitOnBlur"
        />
        <template v-else-if="detail.keys.length">
          <span v-for="(k, i) in detail.keys" :key="k + i" class="key-item">
            <span v-if="i" class="arrow">→</span>{{ k }}
          </span>
        </template>
        <span v-else class="editable">{{ t('detail.none') }}</span>
      </b>
    </div>
  </div>
</template>

<style scoped>
.d-sec { padding: 10px 14px; border-bottom: 1px solid var(--line); }
.d-row {
  display: flex; align-items: baseline; gap: 4px;
  font-size: calc(11.5px * var(--pf, 1)); color: var(--text-dim); padding: 2px 0;
}
.d-row > .k { flex: none; white-space: nowrap; }
.d-row > .v {
  flex: 1; min-width: 0;
  font-weight: 500; color: var(--text); text-align: left;
  white-space: normal; overflow-wrap: break-word;
}
/* 冒号交给 CSS：中文全角、英文半角，词典里不用为标点维护两套文案 */
.k::after { content: '：'; color: var(--text-faint); }
html[lang='en'] .k::after { content: ': '; }
/* 双击可编辑的值：平时是一段文字，悬停才显出「这里能改」 */
.editable { border-radius: 2px; cursor: text; }
.editable:hover {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  box-shadow: inset 0 -1px 0 var(--accent);
}
.empty .editable,
.editable.empty { color: var(--text-faint); }
/* 拍号 / 速度的「未标注」：不斜体，字号与下方调性那一行一致（11px）；
   它只是没填，不是另一种值，不该看起来像另一类字段。 */
.editable.untagged { color: var(--text-faint); font-style: normal; font-size: calc(11px * var(--pf, 1)); }
.edit-input {
  width: 100%; min-width: 0;
  font: inherit; font-size: calc(11.5px * var(--pf, 1)); line-height: 1.45;
  color: var(--text); background: var(--surface-2);
  border: 1px solid var(--accent); border-radius: 2px;
  padding: 1px 4px; outline: none;
}
/* 拍号与速度是短值，撑满一行会把「· 120 BPM」推走 */
.edit-input.meter { width: 46px; }
.edit-input.bpm { width: 54px; }
.keys > .edit-input { flex: 1 1 auto; width: auto; }
/* 调性是一串「c dorian → c natural minor → …」。每个调名是整体、不拆字，
   放不下时整组换到下一行 —— 断在 "f" 和 "natural minor" 之间是最难看的那种 */
.d-row > .keys { display: flex; flex-wrap: wrap; gap: 0 5px; line-height: 1.6; font-size: calc(11px * var(--pf, 1)); }
.keys .key-item { white-space: nowrap; }
.keys .arrow { color: var(--text-faint); margin-right: 5px; }

/* 拍号类型（派生值）：跟在「130 BPM」后面，小一号、淡一点。
   有歧义的拍号（分子 4）颜色稍亮，提示这里有个 ⓘ 可看。 */
.mt-type { font-size: calc(10px * var(--pf, 1)); color: var(--text-faint); letter-spacing: 0.02em; }
.mt-type.amb { color: var(--text-dim); }
/* 圆圈 i：紧挨在「复拍子」右边，13px，和文字同一水平线；SVG 画避免缩放下锯齿。
   对齐细节与尺寸依据见原 App.vue 注释（冒烟里有一条中线断言）。 */
.mt-i {
  display: inline-flex;
  align-items: center;
  justify-content: center;
  width: 13px;
  height: 13px;
  margin-left: 5px;
  color: var(--accent);
  vertical-align: -2px;
  cursor: help;
  outline: none;
  border-radius: 50%;
}
.mt-i svg { display: block; shape-rendering: geometricPrecision; }
/* 钉住时加一圈淡光晕：一眼能看出「这个气泡是点开的，不会自己消失」 */
.mt-i.pinned { box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 30%, transparent); }
</style>
