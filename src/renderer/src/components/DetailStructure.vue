<script setup lang="ts">
/**
 * 详情面板「体裁与结构」小节：体裁 / 曲式 / 作品编号 / 作品号（母作品）
 * 与子体裁 / 速度术语（乐章子项）。
 *
 * 各字段的显示文本由 App 用词表标签算好传进来；编辑、候选补全走 DETAIL_EDIT 注入，
 * 字段 / 模块显隐走 DETAIL_SECTIONS 注入。
 */
import { inject } from 'vue';
import { locale, t } from '../i18n';
import { DETAIL_EDIT, DETAIL_SECTIONS } from '../composables/detailContext';

defineProps<{
  detail: any;
  compositionTypeText: string;
  formText: string;
  formNumberText: string;
  opusNumberText: string;
  subTypeText: string;
  tempoTermText: string;
}>();

const sections = inject(DETAIL_SECTIONS)!;
const { showSection, showField } = sections;
/** 字段在子菜单里的位置 → 用 CSS order 排各行 */
function orderOf(fieldId: string) {
  const i = sections.moduleFields('structure').findIndex((f) => f.id === fieldId);
  return i < 0 ? 0 : i;
}
const {
  editField,
  editDraft,
  editSaving,
  editInputEl,
  startEdit,
  cancelEdit,
  commitOnEnter,
  commitOnBlur,
  onFieldKey,
  onFieldInput,
  applyFieldSug,
  fieldSug,
  fieldSugOpen,
  fieldSugActive,
} = inject(DETAIL_EDIT)!;

/** 候选列表里鼠标划过高亮（模板里不直接给注入的 ref 赋值） */
function setSugActive(i: number) {
  fieldSugActive.value = i;
}
</script>

<template>
  <div data-module="structure"  class="d-sec" v-if="showSection('structure')">
    <div class="d-h plain">{{ t('detail.structure') }}</div>

    <div v-if="showField('structure', 'compositionType')" class="d-pick" data-field="compositionType" :style="{ order: orderOf('compositionType') }">
      <div class="d-row">
        <span class="k">{{ t('detail.compositionType') }}</span>
        <input
          v-if="editField === 'compositionType'"
          ref="editInputEl"
          v-model="editDraft"
          class="edit-input"
          :placeholder="t('detail.editCompositionType')"
          :disabled="editSaving"
          @dblclick.stop
          @keydown.stop
          @keydown="onFieldKey"
          @input="onFieldInput"
          @blur="commitOnBlur"
        />
        <b
          v-else
          class="v editable"
          :class="{ empty: !compositionTypeText }"
          :title="t('detail.editCompositionType')"
          @dblclick.stop="startEdit('compositionType')"
          >{{ compositionTypeText || t('detail.none') }}</b
        >
      </div>
      <ul v-if="editField === 'compositionType' && fieldSugOpen" class="field-sug">
        <li
          v-for="(s, i) in fieldSug"
          :key="s.id"
          :class="{ on: i === fieldSugActive }"
          @mousemove="setSugActive(i)"
          @mousedown.prevent="applyFieldSug(s)"
        >
          <span>{{ locale === 'en' ? s.name : s.display || s.name }}</span>
          <em>{{ t('sug.how.' + s.how) }}</em>
        </li>
      </ul>
    </div>

    <div v-if="showField('structure', 'form')" class="d-pick" data-field="form" :style="{ order: orderOf('form') }">
      <div class="d-row">
        <span class="k">{{ t('detail.form') }}</span>
        <input
          v-if="editField === 'form'"
          ref="editInputEl"
          v-model="editDraft"
          class="edit-input"
          :placeholder="t('detail.editForm')"
          :disabled="editSaving"
          @dblclick.stop
          @keydown.stop
          @keydown="onFieldKey"
          @input="onFieldInput"
          @blur="commitOnBlur"
        />
        <b
          v-else
          class="v editable"
          :class="{ empty: !formText }"
          :title="t('detail.editForm')"
          @dblclick.stop="startEdit('form')"
          >{{ formText || t('detail.none') }}</b
        >
      </div>
      <ul v-if="editField === 'form' && fieldSugOpen" class="field-sug">
        <li
          v-for="(s, i) in fieldSug"
          :key="s.id"
          :class="{ on: i === fieldSugActive }"
          @mousemove="setSugActive(i)"
          @mousedown.prevent="applyFieldSug(s)"
        >
          <span>{{ locale === 'en' ? s.name : s.display || s.name }}</span>
          <em>{{ t('sug.how.' + s.how) }}</em>
        </li>
      </ul>
    </div>

    <!-- 作品编号 / 作品号：古典标题模板里的 No.1 与 Op.2, No.1。
         流行作品没有作品号时填 N/A，中文界面读作「不适用」。
         这两项只对母作品 / 独立作品有意义，乐章子项不重复显示。 -->
    <template v-if="!detail.parentId">
      <div v-if="showField('structure', 'formNumber')" class="d-pick" data-field="formNumber" :style="{ order: orderOf('formNumber') }">
        <div class="d-row">
          <span class="k">{{ t('detail.formNumber') }}</span>
          <input
            v-if="editField === 'formNumber'"
            ref="editInputEl"
            v-model="editDraft"
            class="edit-input"
            :placeholder="t('detail.editFormNumber')"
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
            :class="{ empty: !formNumberText }"
            :title="t('detail.editFormNumber')"
            @dblclick.stop="startEdit('formNumber')"
            >{{ formNumberText || t('detail.none') }}</b
          >
        </div>
      </div>

      <div v-if="showField('structure', 'opusNumber')" class="d-pick" data-field="opusNumber" :style="{ order: orderOf('opusNumber') }">
        <div class="d-row">
          <span class="k">{{ t('detail.opusNumber') }}</span>
          <input
            v-if="editField === 'opusNumber'"
            ref="editInputEl"
            v-model="editDraft"
            class="edit-input"
            :placeholder="t('detail.editOpusNumber')"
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
            :class="{ empty: !opusNumberText }"
            :title="t('detail.editOpusNumber')"
            @dblclick.stop="startEdit('opusNumber')"
            >{{ opusNumberText || t('detail.none') }}</b
          >
        </div>
      </div>
    </template>

    <!-- 乐章的两项：子体裁从体裁树补全，速度术语是自由文本。
         标题模板 `%Sub-Type}` / `%Tempo Term}` 就取这里，缺哪项就整段省略。 -->
    <template v-if="detail.parentId">
      <div v-if="showField('structure', 'subType')" class="d-pick" data-field="subType" :style="{ order: orderOf('subType') }">
        <div class="d-row">
          <span class="k">{{ t('detail.subType') }}</span>
          <input
            v-if="editField === 'subType'"
            ref="editInputEl"
            v-model="editDraft"
            class="edit-input"
            :placeholder="t('detail.editSubType')"
            :disabled="editSaving"
            @dblclick.stop
            @keydown.stop
            @keydown="onFieldKey"
            @input="onFieldInput"
            @blur="commitOnBlur"
          />
          <b
            v-else
            class="v editable"
            :class="{ empty: !subTypeText }"
            :title="t('detail.editSubType')"
            @dblclick.stop="startEdit('subType')"
            >{{ subTypeText || t('detail.none') }}</b
          >
        </div>
        <ul v-if="editField === 'subType' && fieldSugOpen" class="field-sug">
          <li
            v-for="(s, i) in fieldSug"
            :key="s.id"
            :class="{ on: i === fieldSugActive }"
            @mousemove="setSugActive(i)"
            @mousedown.prevent="applyFieldSug(s)"
          >
            <span>{{ locale === 'en' ? s.name : s.display || s.name }}</span>
            <em>{{ t('sug.how.' + s.how) }}</em>
          </li>
        </ul>
      </div>

      <div v-if="showField('structure', 'tempoTerm')" class="d-pick" data-field="tempoTerm" :style="{ order: orderOf('tempoTerm') }">
        <div class="d-row">
          <span class="k">{{ t('detail.tempoTerm') }}</span>
          <input
            v-if="editField === 'tempoTerm'"
            ref="editInputEl"
            v-model="editDraft"
            class="edit-input"
            :placeholder="t('detail.editTempoTerm')"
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
            :class="{ empty: !tempoTermText }"
            :title="t('detail.editTempoTerm')"
            @dblclick.stop="startEdit('tempoTerm')"
            >{{ tempoTermText || t('detail.none') }}</b
          >
        </div>
      </div>
    </template>
  </div>
</template>

<style scoped>
.d-sec { padding: 10px 14px; border-bottom: 1px solid var(--line); display: flex; flex-direction: column; }
.d-h {
  font-size: calc(10px * var(--pf, 1)); letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--text-faint); margin-bottom: 7px; order: -1;
}
/* 「体裁与结构」等中英混排标题不能被 uppercase 把英文拉成全大写 */
.d-h.plain { text-transform: none; letter-spacing: 0.03em; font-size: calc(10.5px * var(--pf, 1)); }
/* 详情里的「标签：值」一律左对齐：label 不换行，值紧跟其后，只在词与词之间换行 */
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
/* 空值（未标注）：灰。显式写一条，不靠与 .editable.empty 的先后顺序 */
.d-row > .v.empty { color: var(--text-faint); font-weight: 400; }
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
.edit-input {
  width: 100%; min-width: 0;
  font: inherit; font-size: calc(11.5px * var(--pf, 1)); line-height: 1.45;
  color: var(--text); background: var(--surface-2);
  border: 1px solid var(--accent); border-radius: 2px;
  padding: 1px 4px; outline: none;
}
/* 字段补全下拉：贴着输入框下沿长出来，不挤动下面的模块 */
.field-sug {
  position: absolute; z-index: 40; top: 100%; left: 0;
  margin: 2px 0 0; padding: 3px; list-style: none;
  min-width: 168px; max-width: 260px; max-height: 208px; overflow: auto;
  background: var(--surface); border: 1px solid var(--line-strong);
  border-radius: 4px; box-shadow: var(--shadow);
  cursor: default;
}
.field-sug li {
  display: flex; justify-content: space-between; align-items: baseline; gap: 10px;
  padding: 3px 6px; border-radius: 3px; cursor: pointer;
  font-size: calc(11.5px * var(--pf, 1)); color: var(--text); line-height: 1.5;
}
.field-sug li.on { background: var(--sel-bg); }
.field-sug em { color: var(--text-faint); font-style: normal; font-size: calc(10px * var(--pf, 1)); }
/* 每行一个可双击编辑的值，候选框贴着这一行长出来（position: relative 挂在单行容器上） */
.d-pick { position: relative; }
</style>
