<script setup lang="ts">
/**
 * MediaRoots — 选项页里的「媒体路径根」清单。
 *
 * 它决定 JSON 里录音的 `file` 引用怎么写（见 shared/recording-ref.js）：
 * 落在某个根下的音频写成「根 id + 相对路径」，换机器后把根指到新位置，
 * 全库引用一次性复活；不落在任何根下的写成 `abs`（仅本机）。
 *
 * 两个交互约束：
 * - **改路径保留 id**：id 是 JSON 引用认的东西，换机器/换盘时必须保留它，
 *   否则所有相对路径都指向一个不存在的根。
 * - **这次改动只影响「以后写回」**：已经写进 JSON 的 `abs` 不会因为加了个根就自动改写。
 *   要重新归属，得让那首作品再写回一次（编辑任意字段 / 重新绑一次音频）。
 *   这一点写在提示里，别让用户以为加了根就全修好了。
 */
import { onMounted, ref } from 'vue';
import { t } from '../i18n';
import CopyPath from './CopyPath.vue';

const api = (window as any).api;

interface Root {
  id: string;
  label: string;
  path: string;
}

const roots = ref<Root[]>([]);
const busy = ref(false);
const err = ref('');
const loaded = ref(false);

function normalize(list: unknown): Root[] {
  if (!Array.isArray(list)) return [];
  return list
    .filter((r: any) => r && typeof r.id === 'string' && typeof r.path === 'string' && r.path)
    .map((r: any) => ({ id: r.id, label: String(r.label ?? ''), path: String(r.path) }));
}

async function load() {
  try {
    const cfg = await api.config.get();
    roots.value = normalize(cfg?.libraryRoots);
  } catch (e: any) {
    err.value = String(e?.message ?? e);
  } finally {
    loaded.value = true;
  }
}

/**
 * 摊平成普通对象再过 IPC。
 *
 * `roots.value` 是 `ref`，Vue 把数组和每个元素都包成了 Proxy；Electron 的
 * structured clone 克隆不了 Proxy，`invoke` 会直接抛
 * `An object could not be cloned.` —— 删根时的报错就是这么来的（RULES 里
 * 早写着这条，我写这个组件时漏了）。
 *
 * 用 `map` 造新对象比 `JSON.parse(JSON.stringify())` 更明确：字段就这三个，
 * 顺带把非字符串的脏值挡掉。
 */
function plainRoots(list: Root[]): Root[] {
  return list.map((r) => ({
    id: String(r.id ?? ''),
    label: String(r.label ?? ''),
    path: String(r.path ?? ''),
  }));
}

/** 所有写操作都走这里：整段替换（少一条就是用户要删它），失败就回头问一次真相 */
async function save(next: Root[]) {
  if (busy.value) return;
  busy.value = true;
  err.value = '';
  try {
    const cfg = await api.config.update({ libraryRoots: plainRoots(next) });
    roots.value = normalize(cfg?.libraryRoots);
  } catch (e: any) {
    err.value = String(e?.message ?? e);
    await load();
  } finally {
    busy.value = false;
  }
}

function newId() {
  return `r-${Date.now().toString(36)}`;
}

async function add() {
  const picked = await api.dialog.pickDirectory().catch(() => null);
  if (!picked) return;
  const path = String(picked);
  if (roots.value.some((r) => r.path.toLowerCase() === path.toLowerCase())) {
    err.value = t('prefs.mediaRootDupe');
    return;
  }
  const label = path.split(/[\\/]/).filter(Boolean).pop() || t('prefs.mediaRoots');
  await save([...roots.value, { id: newId(), label, path }]);
}

/** 换路径但**保留 id**：引用认的是 id，改 id 等于把全库相对路径作废 */
async function changePath(root: Root) {
  const picked = await api.dialog.pickDirectory().catch(() => null);
  if (!picked) return;
  await save(roots.value.map((r) => (r.id === root.id ? { ...r, path: String(picked) } : r)));
}

async function rename(root: Root, value: string) {
  const label = String(value ?? '').trim();
  if (label === root.label) return;
  await save(roots.value.map((r) => (r.id === root.id ? { ...r, label } : r)));
}

async function remove(root: Root) {
  await save(roots.value.filter((r) => r.id !== root.id));
}

onMounted(load);
</script>

<template>
  <div class="roots">
    <ul v-if="roots.length" class="root-list">
      <li v-for="r in roots" :key="r.id" class="root-row">
        <input
          class="root-label"
          :value="r.label"
          :title="t('prefs.mediaRootLabel')"
          :disabled="busy"
          @change="rename(r, ($event.target as HTMLInputElement).value)"
        />
        <CopyPath class="root-path" :path="r.path" kind="dir" />
        <button type="button" class="chip root-btn" :disabled="busy" @click="changePath(r)">
          {{ t('prefs.mediaRootChange') }}
        </button>
        <button type="button" class="chip root-btn" :disabled="busy" @click="remove(r)">
          {{ t('prefs.mediaRootRemove') }}
        </button>
      </li>
    </ul>
    <p v-else-if="loaded" class="faint tiny">{{ t('prefs.mediaRootEmpty') }}</p>

    <div class="zoom-row">
      <button type="button" class="chip" :disabled="busy" @click="add">
        + {{ t('prefs.mediaRootAdd') }}
      </button>
    </div>
    <p v-if="err" class="tiny err">{{ err }}</p>
  </div>
</template>

<style scoped>
.roots {
  display: flex;
  flex-direction: column;
  gap: 8px;
  /*
   * 与上方说明文字拉开：`.tiny` 的 margin 只有 top（6px）没有 bottom，
   * 不给这一项的话说明段紧贴着第一行输入框 —— 用户 2026-12-18 圈出的「太窄」是这里。
   */
  margin-top: 10px;
}
.root-list {
  display: flex;
  flex-direction: column;
  gap: 4px;
  margin: 0;
  padding: 0;
  list-style: none;
}
.root-row {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}
/* 名称可改，路径不可改：路径靠「更改」重新选，避免手打出一个不存在的锚点 */
.root-label {
  flex: 0 0 120px;
  min-width: 0;
  padding: 3px 6px;
  border: 1px solid var(--line);
  border-radius: 4px;
  background: var(--bg);
  color: var(--fg);
  font: inherit;
  font-size: 12px;
}
.root-path {
  flex: 1 1 auto;
  min-width: 0;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  color: var(--fg-faint);
  font-size: 12px;
}
.root-btn {
  flex: 0 0 auto;
}
.err {
  color: var(--danger);
}
</style>
