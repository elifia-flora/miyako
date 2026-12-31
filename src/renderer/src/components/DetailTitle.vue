<script setup lang="ts">
/**
 * 详情面板标题行：可双击编辑的标题 / 模板补全下拉 / 播放按钮。
 */
import { inject } from 'vue';
import { t } from '../i18n';
import { DETAIL_EDIT } from '../composables/detailContext';

defineProps<{
  detail: any;
  titleText: string;
  neteaseUrl: string | null;
}>();

const emit = defineEmits<{
  play: [detail: any];
}>();

const {
  editField,
  editDraft,
  editSaving,
  editInputEl,
  startEdit,
  onFieldKey,
  onFieldInput,
  onFieldCaret,
  applyFieldSug,
  fieldSug,
  fieldSugOpen,
  fieldSugActive,
  commitOnBlur,
} = inject(DETAIL_EDIT)!;
</script>

<template>
  <h2>
    <input
      v-if="editField === 'title'"
      ref="editInputEl"
      v-model="editDraft"
      class="edit-input title"
      :placeholder="t('detail.editTitle')"
      :disabled="editSaving"
      @dblclick.stop
      @keydown.stop
      @keydown="onFieldKey"
      @input="onFieldInput"
      @click="onFieldCaret"
      @blur="commitOnBlur"
    />
    <span
      v-else
      class="editable title-text"
      :title="t('detail.dblclick')"
      @dblclick.stop="startEdit('title')"
      >{{ titleText }}</span
    >
    <ul v-if="editField === 'title' && fieldSugOpen" class="field-sug title-sug">
      <li
        v-for="(s, i) in fieldSug"
        :key="s.id"
        :class="{ on: i === fieldSugActive }"
        @mousemove="fieldSugActive = i"
        @mousedown.prevent="applyFieldSug(s)"
      >
        <span class="sug-name">{{ s.name }}</span>
        <em class="sug-template">{{ s.template ?? s.desc }}</em>
      </li>
    </ul>
    <button
      class="play-btn"
      :title="detail.hasAudio ? t('detail.play.audio') : neteaseUrl ? t('detail.play.cloud') : t('detail.play.none')"
      :disabled="!detail.hasAudio && !neteaseUrl"
      @click="emit('play', detail)"
    >
      ▶
    </button>
  </h2>
</template>

<style scoped>
h2 {
  margin: 0 0 3px; font-size: calc(15px * var(--pf, 1)); font-weight: 500; letter-spacing: 0.02em;
  display: flex; align-items: center; gap: 8px;
  /* 预设补全的下拉贴着标题长出来；不给 h2 定位，它就会跑到整个 detail 的某个祖先上 */
  position: relative;
}
.editable { border-radius: 2px; cursor: text; }
.editable:hover {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  box-shadow: inset 0 -1px 0 var(--accent);
}
/* pre：保留标题里手打的连续空格（nowrap 会把多空格折成一个）。
   仍然不换行、超出省略，和原来的单行行为一致。 */
.title-text { overflow: hidden; text-overflow: ellipsis; white-space: pre; }
.edit-input {
  width: 100%; min-width: 0;
  font: inherit; font-size: calc(11.5px * var(--pf, 1)); line-height: 1.45;
  color: var(--text); background: var(--surface-2);
  border: 1px solid var(--accent); border-radius: 2px;
  padding: 1px 4px; outline: none;
}
.edit-input.title { font-size: calc(15px * var(--pf, 1)); font-weight: 500; letter-spacing: 0.02em; }
h2 .edit-input.title { flex: 1 1 auto; width: auto; }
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
/* 标题预设：名字长得像标识符、模板原文也是模板文本，都跟着 `--tpl-font` 走 */
.title-sug { min-width: 320px; max-width: min(520px, 88vw); }
.title-sug li { display: block; }
.title-sug .sug-name { font-family: var(--tpl-font, var(--font-text)); color: var(--accent); font-size: calc(11.5px * var(--pf, 1)); }
.title-sug .sug-template {
  display: block;
  margin-top: 1px;
  color: var(--text-dim);
  font-family: var(--tpl-font, var(--font-text));
  font-size: calc(10px * var(--pf, 1));
  line-height: 1.45;
  white-space: normal;
  overflow-wrap: anywhere;
}
.play-btn {
  margin-left: auto; flex: none;
  width: 22px; height: 22px; border-radius: 50%;
  border: 1px solid var(--line-strong); color: var(--text-dim);
  font-size: calc(9px * var(--pf, 1)); line-height: 1;
}
.play-btn:hover:not(:disabled) { color: var(--accent); border-color: var(--accent); }
.play-btn:disabled { opacity: 0.35; cursor: not-allowed; }
</style>
