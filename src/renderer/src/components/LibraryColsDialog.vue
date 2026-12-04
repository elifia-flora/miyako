<script setup lang="ts">
import { ref } from 'vue';
import { t } from '../i18n';
import type { LibCol } from '../libraryCols';

const props = defineProps<{ cols: LibCol[] }>();
const emit = defineEmits<{ change: [cols: LibCol[]]; close: [] }>();

const dragId = ref<string | null>(null);
const labels: Record<string, string> = {
  title: 'table.title',
  progress: 'table.progress',
  meter: 'table.meter',
  bpm: 'table.bpm',
  period: 'table.period',
  genre: 'table.genre',
  key: 'table.key',
};

function toggle(id: string) {
  emit(
    'change',
    props.cols.map((c) => (c.id === id ? { ...c, on: !c.on } : c))
  );
}

function dropOn(id: string) {
  const fromId = dragId.value;
  dragId.value = null;
  if (!fromId || fromId === id) return;
  const list = props.cols.slice();
  const from = list.findIndex((c) => c.id === fromId);
  const to = list.findIndex((c) => c.id === id);
  if (from < 0 || to < 0) return;
  const [item] = list.splice(from, 1);
  list.splice(to, 0, item);
  emit('change', list);
}
</script>

<template>
  <div class="modal-mask" @pointerdown.stop @click.self="emit('close')">
    <div class="modal cols-dialog" @keydown.esc="emit('close')">
      <h3>{{ t('cols.title') }}</h3>
      <p class="cols-note">{{ t('cols.note') }}</p>
      <ol class="cols-list">
        <li
          v-for="(c, i) in cols"
          :key="c.id"
          class="cols-row"
          draggable="true"
          @dragstart="dragId = c.id"
          @dragover.prevent
          @drop.prevent="dropOn(c.id)"
        >
          <span class="cols-n num">{{ i + 1 }}</span>
          <span class="cols-grip" aria-hidden="true">⋮⋮</span>
          <label class="cols-name">
            <input type="checkbox" :checked="c.on" @change="toggle(c.id)" />
            {{ c.id === 'bpm' ? 'BPM' : t(labels[c.id]) }}
          </label>
        </li>
      </ol>
      <div class="cols-actions">
        <button class="chip on" @click="emit('close')">{{ t('btn.ok') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 75;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}
.modal {
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  box-shadow: var(--shadow);
  padding: 14px 16px;
}
.cols-dialog { width: 360px; max-width: calc(100vw - 48px); }
.cols-note { margin: 0; color: var(--text-dim); font-size: 11.5px; line-height: 1.5; }
.cols-dialog h3 { margin: 0 0 6px; font-size: 13px; font-weight: 500; }
.cols-list { list-style: none; margin: 12px 0 0; padding: 0; }
.cols-row {
  display: flex;
  align-items: center;
  gap: 8px;
  height: 28px;
  border-bottom: 1px solid var(--line);
  cursor: grab;
}
.cols-n { width: 18px; color: var(--text-faint); text-align: right; }
.cols-grip { color: var(--text-faint); letter-spacing: -1px; }
.cols-name {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--text);
}
.cols-name input { accent-color: var(--accent); }
.cols-actions { display: flex; justify-content: flex-end; margin-top: 14px; }
</style>
