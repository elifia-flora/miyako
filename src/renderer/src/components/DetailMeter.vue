<script setup lang="ts">
/**
 * 详情面板「拍号 / 速度」小节。
 * 两个字段在子菜单里的顺序决定行内显示顺序，行标签跟着换（拍号 / 速度 ↔ 速度 / 拍号）。
 * 拍号类型 ⓘ 的说明气泡本体与悬停/钉住状态仍在 App.vue，这里把事件抛出去。
 */
import { computed, inject } from 'vue';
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

const { showSection, showField, moduleFields } = inject(DETAIL_SECTIONS)!;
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

/** 当前可见的字段，按排序后的顺序（隐藏的跳过） */
const meterFields = computed(() =>
  moduleFields('meter')
    .map((f) => f.id)
    .filter((id) => showField('meter', id))
);
const showMeter = computed(() => showField('meter', 'meter'));
const showBpm = computed(() => showField('meter', 'bpm'));
const label = computed(() => {
  if (showMeter.value && showBpm.value) {
    const ids = moduleFields('meter').map((f) => f.id);
    return ids.indexOf('meter') <= ids.indexOf('bpm')
      ? t('detail.meterBpm')
      : t('detail.bpmMeter');
  }
  return showMeter.value ? t('detail.meterOnly') : t('detail.bpmOnly');
});
</script>

<template>
  <div data-module="meter" v-if="showSection('meter') && meterFields.length" class="d-sec mk-sec">
    <div class="d-row">
      <span class="k">{{ label }}</span>
      <b class="num v">
        <template v-for="(fid, i) in meterFields" :key="fid">
          <span v-if="i > 0" class="dot"> · </span>
          <template v-if="fid === 'meter'">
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
          <template v-else>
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
        </template>
        <template v-if="showMeter && meterKind">
          <span class="dot"> · </span>
          <span class="mt-type" :class="{ amb: meterKind.ambiguous }">
            <span class="mt-kind">{{ t(meterKind.kindKey) }}</span>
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
.k::after { content: '：'; color: var(--text-faint); }
html[lang='en'] .k::after { content: ': '; }
.editable { border-radius: 2px; cursor: text; }
.editable:hover {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  box-shadow: inset 0 -1px 0 var(--accent);
}
.empty .editable,
.editable.empty { color: var(--text-faint); }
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
/* 拍号类型（派生值）：跟在拍号/速度后面，小一号、淡一点 */
.mt-type { font-size: calc(10px * var(--pf, 1)); color: var(--text-faint); letter-spacing: 0.02em; }
.mt-type.amb { color: var(--text-dim); }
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
.mt-i.pinned { box-shadow: 0 0 0 2px color-mix(in srgb, var(--accent) 30%, transparent); }
</style>
