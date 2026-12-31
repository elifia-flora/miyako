<script setup lang="ts">
/**
 * 详情面板「制作 / 发行」小节。字段显隐与就地编辑走注入的详情上下文。
 */
import { computed, inject } from 'vue';
import { t } from '../i18n';
import { DETAIL_EDIT, DETAIL_SECTIONS } from '../composables/detailContext';

type CreditRow = { key: string; label: string; value?: any };

const props = defineProps<{
  /** 已归一化的制作名单（含档案里多出来的未知键） */
  creditRows: CreditRow[];
}>();

const sections = inject(DETAIL_SECTIONS)!;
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

/** 按子菜单里排好的字段顺序输出可见行 */
const visibleRows = computed(() => {
  const byKey = new Map(props.creditRows.map((c) => [c.key, c]));
  const out: CreditRow[] = [];
  for (const f of sections.moduleFields('credits')) {
    const c = byKey.get(f.id);
    if (c && sections.showField('credits', c.key)) {
      out.push(c);
      byKey.delete(c.key);
    }
  }
  for (const c of byKey.values()) if (sections.showField('credits', c.key)) out.push(c);
  return out;
});
</script>

<template>
  <div data-module="credits"  v-if="sections.showSection('credits')" class="d-sec">
    <div class="d-h">{{ t('detail.credits') }}</div>
    <div v-for="c in visibleRows" :key="c.key" class="d-row">
      <span class="k">{{ c.label }}</span>
      <input
        v-if="editField === `credit:${c.key}`"
        ref="editInputEl"
        v-model="editDraft"
        class="edit-input"
        :placeholder="t('detail.editCredit')"
        :disabled="editSaving"
        @dblclick.stop
        @keydown.stop
        @keydown.enter.prevent="commitOnEnter"
        @keydown.esc.prevent="cancelEdit"
        @blur="commitOnBlur"
      />
      <b
        v-else
        class="credit v editable"
        :title="t('detail.editCredit')"
        @dblclick.stop="startEdit(`credit:${c.key}`)"
        >{{ c.value }}</b
      >
    </div>
    <!-- 一条都没有时留一个默认项：否则新登记的曲目没有地方加制作名单 -->
    <div v-if="!creditRows.length" class="d-row">
      <span class="k">{{ t('credit.composer') }}</span>
      <input
        v-if="editField === 'credit:composer'"
        ref="editInputEl"
        v-model="editDraft"
        class="edit-input"
        :placeholder="t('detail.editCredit')"
        :disabled="editSaving"
        @dblclick.stop
        @keydown.stop
        @keydown.enter.prevent="commitOnEnter"
        @keydown.esc.prevent="cancelEdit"
        @blur="commitOnBlur"
      />
      <b
        v-else
        class="credit v editable empty"
        :title="t('detail.editCredit')"
        @dblclick.stop="startEdit('credit:composer')"
        >{{ t('detail.none') }}</b
      >
    </div>
  </div>
</template>

<style scoped>
.d-sec { padding: 10px 14px; border-bottom: 1px solid var(--line); }
.d-h {
  font-size: calc(10px * var(--pf, 1)); letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--text-faint); margin-bottom: 7px;
}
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
/* 制作名单里人名很长，允许换行，不要挤成一条 */
.d-row > .credit { font-size: calc(11px * var(--pf, 1)); line-height: 1.5; }
</style>
