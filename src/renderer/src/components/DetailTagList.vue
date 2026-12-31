<script setup lang="ts">
/**
 * 详情里的一个标签维度：已选标签 + 「添加」选择器。
 * 作曲技法、乐器、演奏技法三处共用同一套结构，只换 dim / label。
 */
import TagPicker from './TagPicker.vue';
import { t } from '../i18n';

type Tag = { id: string; display?: string; [k: string]: any };

defineProps<{
  tags: Tag[];
  trackId: string | null;
  dim: string;
  label: string;
}>();

const emit = defineEmits<{
  remove: [id: string];
  changed: [];
}>();
</script>

<template>
  <div v-if="tags.length" class="tag-list">
    <span v-for="tag in tags" :key="tag.id" class="tag">
      <b>{{ tag.display }}</b>
      <button class="x" :title="t('detail.removeTag')" @click="emit('remove', tag.id)">×</button>
    </span>
  </div>
  <p v-else class="faint tiny">{{ t('detail.none') }}</p>
  <div class="picker-row">
    <TagPicker v-if="trackId" :track-id="trackId" :dim="dim" :label="label" @changed="emit('changed')" />
  </div>
</template>

<style scoped>
.tag-list { display: flex; flex-wrap: wrap; gap: 4px; }
.tag .x {
  color: var(--text-faint); font-size: calc(11px * var(--pf, 1)); line-height: 1;
  padding: 0 0 0 2px;
}
.tag:hover .x { color: var(--accent); }
.picker-row { margin-top: 6px; }
.tiny { font-size: calc(10.5px * var(--pf, 1)); line-height: 1.5; margin: 6px 0 0; }
</style>
