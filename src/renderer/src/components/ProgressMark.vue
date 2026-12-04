<script setup lang="ts">
import { computed, nextTick, ref } from 'vue';
import { t } from '../i18n';
import { progressColor, progressLabel, progressSuggestions, resolveProgress } from '../progressState';

const props = defineProps<{ value: string | null }>();
const emit = defineEmits<{ save: [value: string | null] }>();

const editing = ref(false);
const draft = ref('');
const open = ref(false);
const idx = ref(0);
const inputEl = ref<HTMLInputElement | null>(null);
const sugPos = ref({ left: 0, top: 0, width: 120 });
const sugFont = ref('');

function placeSug() {
  const el = inputEl.value;
  if (!el) return;
  const r = el.getBoundingClientRect();
  sugPos.value = { left: r.left, top: r.bottom + 2, width: Math.max(120, r.width) };
  sugFont.value = getComputedStyle(el).fontSize;
}

const suggestions = computed(() => progressSuggestions(draft.value, t));
const shown = computed(() => progressLabel(props.value, t));
const ink = computed(() => progressColor(props.value));

async function start() {
  editing.value = true;
  draft.value = shown.value;
  open.value = true;
  idx.value = 0;
  await nextTick();
  inputEl.value?.focus();
  inputEl.value?.select();
  placeSug();
}

function commit() {
  if (!editing.value) return;
  editing.value = false;
  open.value = false;
  const next = resolveProgress(draft.value);
  if ((next ?? '') !== (props.value ?? '')) emit('save', next);
}

function cancel() {
  editing.value = false;
  open.value = false;
}

function pick(i: number) {
  const s = suggestions.value[i];
  if (!s) return;
  draft.value = s.label;
  idx.value = i;
  commit();
}

function onKey(ev: KeyboardEvent) {
  if (ev.key === 'ArrowDown' || ev.key === 'ArrowUp') {
    ev.preventDefault();
    const n = suggestions.value.length;
    if (!n) return;
    open.value = true;
    idx.value = ev.key === 'ArrowDown' ? (idx.value + 1) % n : (idx.value - 1 + n) % n;
    return;
  }
  if (ev.key === 'Enter') {
    ev.preventDefault();
    if (open.value && suggestions.value[idx.value]) pick(idx.value);
    else commit();
    return;
  }
  if (ev.key === 'Escape') {
    ev.preventDefault();
    cancel();
  }
}
</script>

<template>
  <span class="pm" @dblclick.stop="start" @mousedown.stop>
    <input
      v-if="editing"
      ref="inputEl"
      v-model="draft"
      class="pm-input"
      :placeholder="t('detail.untagged')"
      @keydown.stop="onKey"
      @input="open = true; idx = 0; placeSug()"
      @blur="commit"
    />
    <span v-else class="pm-text" :class="{ empty: !value }" :style="value ? { color: ink } : undefined">
      {{ value ? shown : '—' }}
    </span>
    <Teleport to="body">
    <ul
      v-if="editing && open && suggestions.length"
      class="pm-sug"
      :style="{ left: sugPos.left + 'px', top: sugPos.top + 'px', width: sugPos.width + 'px', fontSize: sugFont }"
      @mousedown.prevent
    >
      <li
        v-for="(s, i) in suggestions"
        :key="s.value"
        :class="{ on: i === idx }"
        @mousemove="idx = i"
        @mousedown.prevent="pick(i)"
      >
        <span :style="{ color: progressColor(s.value) }">{{ s.label }}</span>
      </li>
    </ul>
    </Teleport>
  </span>
</template>

<style scoped>
.pm { position: relative; display: block; min-width: 0; }
.pm-text {
  display: block;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  font-weight: 400;
  font-style: normal;
  opacity: 1;
}
.pm-text.empty { color: var(--text-faint); }
.pm-input {
  width: 100%;
  height: calc(20px * var(--pf, 1));
  padding: 0 4px;
  font: inherit;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--accent);
  border-radius: 2px;
}
.pm-sug {
  position: fixed;
  z-index: 80;
  min-width: 120px;
  margin: 0;
  padding: 4px 0;
  list-style: none;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: 4px;
  box-shadow: var(--raise-shadow);
}
.pm-sug li { padding: 3px 8px; cursor: default; }
.pm-sug li.on { background: var(--sel-bg); }
</style>
