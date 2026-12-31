<script setup lang="ts">
/** 详情面板「调性」小节。 */
import { inject } from 'vue';
import { t } from '../i18n';
import { DETAIL_EDIT, DETAIL_SECTIONS } from '../composables/detailContext';

defineProps<{ detail: any }>();

const { showSection } = inject(DETAIL_SECTIONS)!;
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
  <div data-module="key" v-if="showSection('key')" class="d-sec mk-sec">
    <div class="d-row">
      <span class="k">{{ t('detail.key') }}</span>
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
.keys > .edit-input { flex: 1 1 auto; width: auto; }
/* 调性是一串「c dorian → c natural minor → …」：整组换行，不把调名拆开；字号/颜色/字重沿用 .d-row > .v */
.d-row > .keys { display: flex; flex-wrap: wrap; gap: 0 5px; line-height: 1.6; }
.keys .key-item { white-space: nowrap; }
.keys .arrow { color: var(--text-faint); margin-right: 5px; }
</style>
