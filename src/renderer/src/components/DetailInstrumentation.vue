<script setup lang="ts">
/**
 * 乐器组合：摘要（可双击编辑）+ 乐器 + 演奏技法。
 * 三个字段可各自在右键菜单里独立开关，显隐走注入的详情上下文。
 */
import { inject } from 'vue';
import { t } from '../i18n';
import { DETAIL_EDIT, DETAIL_SECTIONS } from '../composables/detailContext';
import DetailTagList from './DetailTagList.vue';

defineProps<{
  detail: any;
  tagsByDim: Record<string, any[]>;
  trackId: string | null;
}>();

const emit = defineEmits<{
  removeTag: [id: string];
  changed: [];
}>();

const sections = inject(DETAIL_SECTIONS)!;
/** 字段在子菜单里的位置 → 用 CSS order 排三个子块，不动模板结构 */
function orderOf(fieldId: string) {
  const i = sections.moduleFields('instrumentation').findIndex((f) => f.id === fieldId);
  return i < 0 ? 0 : i;
}
const {
  editField,
  editDraft,
  editSaving,
  editInputEl,
  startEdit,
  commitOnEnter,
  cancelEdit,
  commitOnBlur,
} = inject(DETAIL_EDIT)!;
</script>

<template>
  <div data-module="instrumentation"  v-if="sections.showSection('instrumentation')" class="d-sec">
    <div class="d-h plain">{{ t('detail.instrumentation') }}</div>
    <div
      v-if="sections.showField('instrumentation', 'instrumentationAbstract')"
      class="d-row"
      :style="{ order: orderOf('instrumentationAbstract') }"
    >
      <span class="k">{{ t('detail.instrumentationAbstract') }}</span>
      <input
        v-if="editField === 'instrumentationAbstract'"
        ref="editInputEl"
        v-model="editDraft"
        class="edit-input"
        :placeholder="t('detail.editAbstract')"
        :disabled="editSaving"
        @dblclick.stop
        @keydown.stop
        @keydown.enter.prevent="commitOnEnter"
        @keydown.esc.prevent="cancelEdit"
        @blur="commitOnBlur"
      />
      <b
        v-else
        class="v editable"
        :class="{ empty: !detail.instrumentationAbstract }"
        :title="t('detail.editAbstract')"
        @dblclick.stop="startEdit('instrumentationAbstract')"
        >{{ detail.instrumentationAbstract || t('detail.none') }}</b
      >
    </div>

    <div
      v-if="sections.showField('instrumentation', 'instruments')"
      class="d-sub"
      :style="{ order: orderOf('instruments') }"
    >
      <div class="d-sub-h">{{ t('detail.instruments') }}</div>
      <DetailTagList
        :tags="tagsByDim.instrument ?? []"
        :track-id="trackId"
        dim="instrument"
        :label="t('detail.addInstrument')"
        @remove="emit('removeTag', $event)"
        @changed="emit('changed')"
      />
    </div>

    <div
      v-if="sections.showField('instrumentation', 'instrumentTech')"
      class="d-sub"
      :style="{ order: orderOf('instrumentTech') }"
    >
      <div class="d-sub-h">{{ t('detail.instrumentTech') }}</div>
      <DetailTagList
        :tags="tagsByDim.instrument_technique ?? []"
        :track-id="trackId"
        dim="instrument_technique"
        :label="t('detail.addInstrumentTech')"
        @remove="emit('removeTag', $event)"
        @changed="emit('changed')"
      />
    </div>
  </div>
</template>

<style scoped>
.d-sec { padding: 10px 14px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; }
.d-h {
  font-size: calc(10px * var(--pf, 1)); letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--text-faint); margin-bottom: 7px; order: -1;
}
.d-h.plain { text-transform: none; letter-spacing: 0.03em; font-size: calc(10.5px * var(--pf, 1)); }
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
.d-row > .v.empty { color: var(--text-faint); font-weight: 400; }
.k::after { content: '：'; color: var(--text-faint); }
html[lang='en'] .k::after { content: ': '; }
.editable { border-radius: 2px; cursor: text; }
.editable:hover {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  box-shadow: inset 0 -1px 0 var(--accent);
}
.empty .editable,
.editable.empty { color: var(--text-faint); }
.edit-input {
  width: 100%; min-width: 0;
  font: inherit; font-size: calc(11.5px * var(--pf, 1)); line-height: 1.45;
  color: var(--text); background: var(--surface-2);
  border: 1px solid var(--accent); border-radius: 2px;
  padding: 1px 4px; outline: none;
}
/* 乐器组合里的子块：摘要下面挂「乐器」「演奏技法」，靠一道竖线分层 */
.d-sub { margin-top: 10px; }
.d-sub-h {
  font-size: calc(10px * var(--pf, 1)); color: var(--text-faint); margin-bottom: 5px;
  padding-left: 6px; border-left: 2px solid var(--line);
}
</style>
