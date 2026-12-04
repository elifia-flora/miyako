<script setup lang="ts">
import { computed, nextTick, onBeforeUnmount, onMounted, ref, watch } from 'vue';
import { FACTORY_FIELDS, FACTORY_GROUPS } from '@shared/factory-catalog.js';
import { patchFromFields } from '@shared/factory-file.js';
import { t } from '../i18n';

const props = defineProps<{ snapshot: () => Record<string, any> }>();
const api = (window as any).api;
const STORE = 'ma-factory-sync';

type Preset = { name: string; keys: string[] };
type Mode = 'push' | 'auto' | null;

const auto = ref(false);
const autoKeys = ref<string[]>([]);
const pushKeys = ref<string[] | null>(null);
const presets = ref<Preset[]>([]);
const mode = ref<Mode>(null);
const checked = ref<Record<string, boolean>>({});
const presetName = ref('');
const presetFind = ref('');
const presetFindCount = ref(0);
const presetsEl = ref<HTMLElement | null>(null);
const msg = ref('');
const msgBad = ref(false);
const changes = ref<{ id: string; before: unknown; after: unknown }[]>([]);
type LogEntry = { file: string; at: string; changes: { id: string; before: unknown; after: unknown }[] };
const logs = ref<LogEntry[]>([]);
const showLog = ref(false);
let presetFindTimer = 0;

const groups = computed(() =>
  FACTORY_GROUPS.map((g) => ({
    ...g,
    fields: FACTORY_FIELDS.filter((f) => f.group === g.id),
  })).filter((g) => g.fields.length)
);

function fieldLabel(f: { label?: string; parts?: string[] }) {
  if (f.parts?.length) return f.parts.map((k) => t(k)).join(' ');
  return t(f.label || '');
}

function loadStore() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) || '{}');
    auto.value = raw.auto === true;
    autoKeys.value = Array.isArray(raw.autoKeys) ? raw.autoKeys.filter((id: string) => FACTORY_FIELDS.some((f) => f.id === id)) : [];
    pushKeys.value = Array.isArray(raw.pushKeys) ? raw.pushKeys.filter((id: string) => FACTORY_FIELDS.some((f) => f.id === id)) : null;
    presets.value = Array.isArray(raw.presets)
      ? raw.presets
          .filter((p: any) => p && typeof p.name === 'string' && Array.isArray(p.keys))
          .map((p: any) => ({
            name: p.name,
            keys: p.keys.filter((id: string) => FACTORY_FIELDS.some((f) => f.id === id)),
          }))
      : [];
  } catch {
    /* 坏了就当没有预设 */
  }
}

function saveStore() {
  try {
    localStorage.setItem(
      STORE,
      JSON.stringify({
        auto: auto.value,
        autoKeys: autoKeys.value,
        pushKeys: pushKeys.value,
        presets: presets.value,
      })
    );
  } catch {
    /* 存不下，这次会话里还在 */
  }
}

function fillChecks(ids: string[] | null) {
  const on = new Set(ids ?? FACTORY_FIELDS.map((f) => f.id));
  const next: Record<string, boolean> = {};
  for (const f of FACTORY_FIELDS) next[f.id] = on.has(f.id);
  checked.value = next;
}

function chosenIds() {
  return FACTORY_FIELDS.filter((f) => checked.value[f.id]).map((f) => f.id);
}

function openPush() {
  msg.value = '';
  fillChecks(pushKeys.value);
  presetName.value = '';
  presetFind.value = '';
  presetFindCount.value = 0;
  clearPresetFindMark();
  mode.value = 'push';
}

function openAuto() {
  msg.value = '';
  fillChecks(autoKeys.value);
  presetName.value = '';
  presetFind.value = '';
  presetFindCount.value = 0;
  clearPresetFindMark();
  mode.value = 'auto';
}

function setAll(on: boolean) {
  const next: Record<string, boolean> = {};
  for (const f of FACTORY_FIELDS) next[f.id] = on;
  checked.value = next;
}

function toggle(id: string, on: boolean) {
  checked.value = { ...checked.value, [id]: on };
}

function setAuto(on: boolean) {
  auto.value = on;
  saveStore();
}

function savePreset() {
  const name = presetName.value.trim();
  if (!name) {
    msg.value = t('prefs.factoryPresetNeed');
    msgBad.value = true;
    return;
  }
  const keys = chosenIds();
  const rest = presets.value.filter((p) => p.name !== name);
  presets.value = [...rest, { name, keys }];
  presetName.value = '';
  saveStore();
  msg.value = '';
}

function loadPreset(p: Preset) {
  fillChecks(p.keys);
}

function removePreset(name: string) {
  presets.value = presets.value.filter((p) => p.name !== name);
  saveStore();
}

function labelOf(id: string) {
  const f = FACTORY_FIELDS.find((x) => x.id === id);
  return f ? fieldLabel(f) : id;
}

function fmtVal(v: unknown) {
  if (v == null) return '—';
  if (typeof v === 'string') return v === '' ? '""' : v;
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  try {
    return JSON.stringify(v);
  } catch {
    return String(v);
  }
}

function clearPresetFindMark() {
  (CSS as any).highlights?.delete('fd-preset-hit');
}

function runPresetFind() {
  presetFindTimer = 0;
  clearPresetFindMark();
  const root = presetsEl.value;
  const q = presetFind.value.trim();
  if (!root || !q) {
    presetFindCount.value = 0;
    return;
  }
  const needle = q.toLowerCase();
  const ranges: Range[] = [];
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
    acceptNode(node) {
      const text = node.nodeValue ?? '';
      if (!text.trim()) return NodeFilter.FILTER_REJECT;
      const el = (node as Text).parentElement;
      if (!el || el.closest('input, textarea, .fd-chip-x')) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    },
  });
  let node: Node | null;
  while ((node = walker.nextNode())) {
    const text = node.nodeValue ?? '';
    const hay = text.toLowerCase();
    let from = 0;
    while (from < hay.length) {
      const i = hay.indexOf(needle, from);
      if (i < 0) break;
      const end = i + needle.length;
      const range = document.createRange();
      range.setStart(node, i);
      range.setEnd(node, end);
      ranges.push(range);
      from = end;
    }
  }
  presetFindCount.value = ranges.length;
  if (!ranges.length) return;
  const HighlightCtor = (window as any).Highlight;
  if (HighlightCtor && (CSS as any).highlights) {
    (CSS as any).highlights.set('fd-preset-hit', new HighlightCtor(...ranges));
  }
  (ranges[0].startContainer as Text).parentElement?.closest('.fd-chip')?.scrollIntoView({ block: 'nearest' });
}

function onPresetFind(ev: Event) {
  presetFind.value = (ev.target as HTMLInputElement).value;
  if (presetFindTimer) window.clearTimeout(presetFindTimer);
  presetFindTimer = window.setTimeout(runPresetFind, 150);
}

async function loadLogs() {
  try {
    const res = await api.factory.logs();
    logs.value = Array.isArray(res) ? res : [];
  } catch {
    logs.value = [];
  }
}

function formatAt(at: string) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return at;
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

async function openLogDir() {
  try {
    await api.factory.openLogDir();
  } catch {
    /* 目录打不开时按钮还在 */
  }
}

function explain(res: { ok?: boolean; code?: string; n?: number; changes?: { id: string; before: unknown; after: unknown }[] }) {
  if (res?.ok) {
    changes.value = Array.isArray(res.changes) ? res.changes : [];
    msg.value = t('prefs.factoryWrote', { n: res.n ?? 0, c: changes.value.length });
    msgBad.value = false;
    void loadLogs();
    return true;
  }
  msgBad.value = true;
  msg.value = t(res?.code === 'badfile' ? 'prefs.factoryBadFile' : 'prefs.factoryPackaged');
  return false;
}

async function confirm() {
  const ids = chosenIds();
  if (!ids.length) {
    msg.value = t('prefs.factoryEmpty');
    msgBad.value = true;
    return;
  }
  if (mode.value === 'auto') {
    autoKeys.value = ids;
    saveStore();
    mode.value = null;
    msg.value = t('prefs.factoryAutoOn');
    msgBad.value = false;
    return;
  }
  pushKeys.value = ids;
  saveStore();
  const { patch } = patchFromFields(ids, props.snapshot());
  try {
    const res = await api.factory.patch(patch);
    if (explain(res)) mode.value = null;
  } catch {
    msg.value = t('prefs.factoryPackaged');
    msgBad.value = true;
  }
}

async function openFile() {
  try {
    const res = await api.factory.open();
    if (!res?.ok) {
      msg.value = t('prefs.factoryPackaged');
      msgBad.value = true;
    }
  } catch {
    msg.value = t('prefs.factoryPackaged');
    msgBad.value = true;
  }
}

onMounted(() => {
  loadStore();
  void loadLogs();
});
watch(presets, async () => {
  if (!presetFind.value.trim()) return;
  await nextTick();
  runPresetFind();
});
watch(mode, (m) => {
  if (m) return;
  presetFind.value = '';
  presetFindCount.value = 0;
  clearPresetFindMark();
});
onBeforeUnmount(() => {
  if (presetFindTimer) window.clearTimeout(presetFindTimer);
  clearPresetFindMark();
});
</script>

<template>
  <div class="fd">
    <div class="fd-h">{{ t('prefs.factoryTitle') }}</div>
    <p class="fd-note">{{ t('prefs.factoryNote') }}</p>
    <div class="fd-actions">
      <button type="button" class="chip" @click="openPush">{{ t('prefs.factoryButton') }}</button>
      <button type="button" class="chip" @click="openFile">{{ t('prefs.factoryOpen') }}</button>
    </div>
    <label class="fd-row fd-auto">
      <input type="checkbox" :checked="auto" @change="setAuto(($event.target as HTMLInputElement).checked)" />
      <span>{{ t('prefs.factoryAuto') }}</span>
    </label>
    <p class="fd-note">{{ t('prefs.factoryAutoHint') }}</p>
    <button type="button" class="chip" @click="openAuto">{{ t('prefs.factoryAutoPick') }}</button>
    <p v-if="msg" class="fd-msg" :class="{ bad: msgBad }">{{ msg }}</p>
    <div v-if="logs.length" class="fd-log-actions">
      <button type="button" class="chip" @click="showLog = true">{{ t('prefs.factoryChangeLog') }}</button>
      <button type="button" class="chip" @click="openLogDir">{{ t('prefs.factoryOpenLogDir') }}</button>
    </div>
  </div>

  <Teleport to="body">
    <div v-if="mode" class="fd-mask" @click.self="mode = null">
      <div class="fd-dialog" role="dialog" :aria-label="t(mode === 'push' ? 'prefs.factoryDialog' : 'prefs.factoryAutoDialog')">
        <h3>{{ t(mode === 'push' ? 'prefs.factoryDialog' : 'prefs.factoryAutoDialog') }}</h3>
        <div class="fd-find">
          <input
            class="fd-name"
            :value="presetFind"
            :placeholder="t('prefs.factoryPresetFind')"
            @input="onPresetFind"
          />
          <p v-if="presetFind.trim() && presetFindCount === 0" class="fd-find-empty">{{ t('prefs.factoryPresetNone') }}</p>
        </div>
        <div class="fd-preset">
          <input
            v-model="presetName"
            class="fd-name"
            :placeholder="t('prefs.factoryPresetPh')"
            @keydown.enter.prevent="savePreset"
          />
          <button type="button" class="chip" @click="savePreset">{{ t('prefs.factoryPresetSave') }}</button>
        </div>
        <div v-if="presets.length" ref="presetsEl" class="fd-presets">
          <span v-for="p in presets" :key="p.name" class="fd-chip">
            <button type="button" class="fd-chip-name" @click="loadPreset(p)">{{ p.name }}</button>
            <button type="button" class="fd-chip-x" :aria-label="p.name" @click="removePreset(p.name)">×</button>
          </span>
        </div>
        <div class="fd-tools">
          <button type="button" class="chip" @click="setAll(true)">{{ t('prefs.factoryAll') }}</button>
          <button type="button" class="chip" @click="setAll(false)">{{ t('prefs.factoryNone') }}</button>
        </div>
        <div class="fd-list">
          <section v-for="g in groups" :key="g.id" class="fd-group">
            <div class="fd-gh">{{ t(g.label) }}</div>
            <label v-for="f in g.fields" :key="f.id" class="fd-row">
              <input type="checkbox" :checked="checked[f.id]" @change="toggle(f.id, ($event.target as HTMLInputElement).checked)" />
              <span>{{ fieldLabel(f) }}</span>
            </label>
          </section>
        </div>
        <div class="fd-foot">
          <button type="button" class="chip" @click="mode = null">{{ t('prefs.close') }}</button>
          <button type="button" class="chip fd-go" @click="confirm">
            {{ t(mode === 'push' ? 'prefs.factoryApply' : 'prefs.factoryAutoSave') }}
          </button>
        </div>
      </div>
    </div>
  </Teleport>
  <Teleport to="body">
    <div v-if="showLog" class="fd-mask fd-log-mask" @click.self="showLog = false">
      <div class="fd-dialog" role="dialog" :aria-label="t('prefs.factoryLogTitle')">
        <h3>{{ t('prefs.factoryLogTitle') }}</h3>
        <div class="fd-list">
          <section v-for="entry in logs" :key="entry.file" class="fd-log-batch">
            <div class="fd-log-time">{{ formatAt(entry.at) }}</div>
            <section v-for="c in entry.changes" :key="entry.file + c.id" class="fd-log">
              <div class="fd-log-name">{{ labelOf(c.id) }}</div>
              <div class="fd-log-line"><span class="k">{{ t('prefs.factoryBefore') }}</span><span class="before">{{ fmtVal(c.before) }}</span></div>
              <div class="fd-log-line"><span class="k">{{ t('prefs.factoryAfter') }}</span><span class="after">{{ fmtVal(c.after) }}</span></div>
            </section>
          </section>
        </div>
        <div class="fd-foot">
          <button type="button" class="chip" @click="showLog = false">{{ t('prefs.close') }}</button>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<style scoped>
.fd-h {
  font-size: 10px;
  letter-spacing: 0.08em;
  text-transform: uppercase;
  color: var(--text-faint);
  margin-bottom: 6px;
}
.fd-note {
  margin: 0 0 8px;
  font-size: 10.5px;
  line-height: 1.45;
  color: var(--text-faint);
}
.fd-actions { display: flex; flex-wrap: wrap; gap: 8px; }
.fd-auto { margin-top: 16px; }
.fd-msg { margin: 8px 0 0; font-size: 10.5px; color: var(--accent); }
.fd-msg.bad { color: var(--warn); }
.fd-log-actions { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 8px; }
.fd-log-batch { margin-top: 16px; }
.fd-log-batch:first-child { margin-top: 0; }
.fd-log-time { font-size: 10.5px; color: var(--text-dim); }
.fd-find { margin-bottom: 8px; }
.fd-find .fd-name { width: 100%; box-sizing: border-box; }
.fd-find-empty { margin: 4px 0 0; font-size: 10.5px; color: var(--text-faint); }
.fd-log { margin-top: 14px; }
.fd-log:first-child { margin-top: 4px; }
.fd-log-name { font-size: 12px; color: var(--text); }
.fd-log-line {
  display: flex;
  gap: 8px;
  margin-top: 4px;
  font-size: 11.5px;
  color: var(--text);
}
.fd-log-line .k { flex: none; width: 2.5em; color: var(--text-dim); }
.fd-log-line .before { color: var(--warn); }
.fd-log-line .after { color: var(--text); }
.fd-log-line span:last-child { min-width: 0; overflow-wrap: anywhere; }
.fd-log-mask { z-index: 78; }
.fd-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-height: 22px;
  font-size: 11.5px;
  color: var(--text);
}
.fd-row input[type="checkbox"] {
  appearance: none;
  -webkit-appearance: none;
  margin: 0;
  padding: 0;
  flex: none;
  width: 13px;
  height: 13px;
  background: transparent;
  border: 0;
  cursor: pointer;
  position: relative;
}
.fd-row input[type="checkbox"]::before {
  content: '';
  position: absolute;
  inset: 0;
  border: 1px solid var(--line-strong);
  border-radius: 3px;
  background: var(--surface-2);
}
.fd-row input[type="checkbox"]:hover::before { border-color: var(--accent); }
.fd-row input[type="checkbox"]:checked::before {
  background: var(--accent);
  border-color: var(--accent);
}
.fd-row input[type="checkbox"]:checked::after {
  content: '';
  position: absolute;
  left: 4px;
  top: 1px;
  width: 3px;
  height: 6px;
  border: solid #fff;
  border-width: 0 1.6px 1.6px 0;
  transform: rotate(43deg);
}
.fd-row input[type="checkbox"]:focus-visible::before {
  box-shadow: 0 0 0 2px rgba(var(--accent-rgb), 0.35);
}
.fd-mask {
  position: fixed;
  inset: 0;
  z-index: 76;
  background: rgba(0, 0, 0, 0.45);
  display: flex;
  align-items: center;
  justify-content: center;
}
.fd-dialog {
  width: 520px;
  max-width: calc(100vw - 48px);
  max-height: calc(100vh - 48px);
  display: flex;
  flex-direction: column;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  box-shadow: var(--shadow);
  padding: 14px 16px 12px;
  color: var(--text);
}
.fd-dialog h3 { margin: 0 0 10px; font-size: 13px; font-weight: 500; }
.fd-preset { display: flex; gap: 8px; align-items: center; }
.fd-name {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 8px;
  font: inherit;
  font-size: 12px;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 4px;
}
.fd-name:focus { outline: none; border-color: var(--accent); }
.fd-presets { display: flex; flex-wrap: wrap; gap: 6px; margin-top: 8px; }
.fd-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  border: 1px solid var(--line);
  border-radius: 10px;
  background: var(--surface-2);
}
.fd-chip-name, .fd-chip-x {
  border: 0;
  background: transparent;
  color: var(--text-dim);
  font: inherit;
  cursor: pointer;
}
.fd-chip-name { padding: 0 2px 0 8px; font-size: 11px; }
.fd-chip-name:hover, .fd-chip-x:hover { color: var(--text); }
.fd-chip-x { width: 18px; font-size: 13px; line-height: 1; }
.fd-tools { display: flex; gap: 8px; margin-top: 14px; }
.fd-list {
  margin-top: 8px;
  overflow: auto;
  min-height: 0;
  padding-right: 4px;
}
.fd-group { margin-top: 16px; }
.fd-group:first-child { margin-top: 4px; }
.fd-gh {
  margin-bottom: 4px;
  font-size: 10px;
  letter-spacing: 0.06em;
  text-transform: uppercase;
  color: var(--text-dim);
}
.fd-foot {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
  margin-top: 14px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}
.fd-go {
  color: var(--accent);
  border-color: color-mix(in srgb, var(--accent) 45%, transparent);
}
</style>

<style>
::highlight(fd-preset-hit) {
  background-color: color-mix(in srgb, var(--accent) 34%, transparent);
}
</style>
