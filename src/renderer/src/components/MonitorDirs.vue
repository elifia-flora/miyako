<script setup lang="ts">
/**
 * MonitorDirs — 「监控指定路径的文件变化」的管理窗口。
 *
 * 为什么是应用内模态而不是独立 BrowserWindow：
 *   独立窗口要接缩放同步（RULES 红线 17）、主题广播、窗口几何记忆一整套；
 *   而这个窗口一次只开一会儿，改完就关。模态最省、也不会和主界面的主题脱节。
 *
 * 数据只有一个来源：**主进程的快照**。每次操作都拿服务端回来的新快照整块重画，
 * 界面不自己拼状态 —— 状态机在主进程（`deriveStatus`），两边各算一遍一定会说岔。
 * 扫描期间主进程会广播 `monitor:changed`，所以这里的「扫描中 / 排队 N」
 * 是活的，不需要用户手点刷新。
 *
 * 输入框的坑：间隔是「一位小数的分钟」，`<input type="number">` 在部分区域设置下
 * 会把小数点吃掉（有的地方认逗号），所以用文本框 + 自己解析（`parseIntervalMin`）。
 * 失焦 / 回车才提交，边打字边提交会把 "3" 这种中间态写进配置文件。
 */
import { computed, onBeforeUnmount, onMounted, reactive, ref } from 'vue';
import { parseIntervalMin } from '@shared/monitor.js';
import { t } from '../i18n';
import CopyPath from './CopyPath.vue';
import { showDir } from '../paths';

const api = (window as any).api;

const emit = defineEmits<{
  close: [];
  /** 合并了同名组：曲目数量和列表都变了，父级要重新拉一次 */
  changed: [];
}>();

const snap = ref<any>(null);
const err = ref('');
const pathDraft = ref('');
const busy = ref(false);
/** 每个目录的间隔输入框正在敲的内容（和快照分开，否则打字会被广播顶掉） */
const intervalDraft = reactive<Record<string, string>>({});
/** 重复文件那两下确认：先点一下变成「再点一次…」，3 秒内再点才真做 */
const pending = reactive<Record<string, { action: string; until: number }>>({});

let offChanged: (() => void) | null = null;

function stamp(ms: number) {
  const d = new Date(ms);
  const p = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
}

function statusText(d: any) {
  return t(`mon.status.${d.status}`);
}

function apply(next: any) {
  snap.value = next;
  for (const d of next?.dirs ?? []) {
    // 没在编辑这一格时才跟着快照走；正在打字就保留用户敲的内容
    if (intervalDraft[d.id] === undefined) intervalDraft[d.id] = Number(d.intervalMin).toFixed(1);
  }
}

async function refresh() {
  try {
    apply(await api.monitor.snapshot());
  } catch (e) {
    showError(e);
  }
}

/**
 * 错误只给一句话，键名从异常里抠出来。
 * 主进程抛的是 `mon.err.*`（IPC 会把 message 包一层），所以用正则找，别整段显示给用户。
 */
function showError(e: any) {
  const raw = String(e?.message ?? e);
  const m = /mon\.err\.[A-Za-z0-9_]+/.exec(raw);
  err.value = m ? t(m[0]) : t('mon.err.failed', { note: raw });
}

/** 所有写操作都走这一条：统一忙态、统一错误、统一重画 */
async function run(fn: () => Promise<any>) {
  if (busy.value) return;
  busy.value = true;
  err.value = '';
  try {
    const next = await fn();
    if (next) apply(next);
  } catch (e) {
    showError(e);
    /**
     * 写失败之后必须回头问一次真相：这一格输入框里可能还留着用户敲的值，
     * 而库里根本没改（比如间隔非法被主进程拒了）。以服务端快照为准再画一遍，
     * 界面不能显示一个「看起来已保存」的假状态。
     */
    await refresh();
    for (const d of snap.value?.dirs ?? []) intervalDraft[d.id] = Number(d.intervalMin).toFixed(1);
  } finally {
    busy.value = false;
  }
}

async function addByPick() {
  const dirs = await api.monitor.pickDirs().catch(() => []);
  if (!dirs?.length) return;
  for (const p of dirs) {
    // 一个路径失败（多半是「已经加过了」）不该挡住后面几个
    await api.monitor.add(String(p)).then(apply).catch((e: any) => {
      if (!err.value) showError(e);
    });
  }
}

function addByPath() {
  const p = pathDraft.value.trim();
  if (!p) {
    err.value = t('mon.err.emptyPath');
    return;
  }
  void run(async () => {
    const next = await api.monitor.add(p);
    pathDraft.value = '';
    return next;
  });
}

function toggle(d: any) {
  void run(() => api.monitor.setEnabled(d.id, !d.enabled));
}

function scanNow(d: any) {
  void run(() => api.monitor.scanNow(d.id));
}

function remove(d: any) {
  void run(() => api.monitor.remove(d.id));
}

/** 间隔提交：解析不了就还原成快照里的值，不要写进配置 */
function commitInterval(d: any) {
  const next = parseIntervalMin(intervalDraft[d.id]);
  if (next == null) {
    intervalDraft[d.id] = Number(d.intervalMin).toFixed(1);
    return;
  }
  intervalDraft[d.id] = next.toFixed(1);
  if (next === Number(d.intervalMin)) return;
  void run(() => api.monitor.update(d.id, { intervalMin: next }));
}

function toggleScanOnStart(d: any) {
  void run(() => api.monitor.update(d.id, { scanOnStart: !d.scanOnStart }));
}

function openLog() {
  void api.monitor.openLogDir().catch(() => undefined);
}

/**
 * 重复文件：破坏性的两下确认。
 *
 * 「仅删登记」和「保留并不再提醒」都不动文件，点一下就执行；
 * 「移入回收站」「彻底删除」动的是用户的文件，第一次点只换文案，3 秒内再点才真的做。
 */
function actDup(dup: any, action: string) {
  const key = dup.key;
  const needsConfirm = action === 'trash' || action === 'delete';
  if (needsConfirm && pending[key]?.action !== action) {
    pending[key] = { action, until: Date.now() + 3000 };
    // 3 秒后自己退回常态文案。不靠模板里读 Date.now()：那个不会触发重渲染
    window.setTimeout(() => {
      if (pending[key] && pending[key].until <= Date.now()) delete pending[key];
    }, 3100);
    return;
  }
  delete pending[key];
  void run(() => api.monitor.resolveDuplicate(key, action));
}

function dupLabel(dup: any, action: string) {
  if (!(pending[dup.key]?.action === action)) {
    return action === 'keep' ? t('mon.dupKeep')
      : action === 'unregister' ? t('mon.dupUnregister')
        : action === 'trash' ? t('mon.dupTrash')
          : t('mon.dupDelete');
  }
  return action === 'trash' ? t('mon.dupTrashConfirm') : t('mon.dupDeleteConfirm');
}

const dupTotal = computed(() => snap.value?.duplicates?.length ?? 0);

/* ------------------------------------------------------------------ */
/* 同名不同格式：存量里还是两条独立作品的那些组                        */
/* ------------------------------------------------------------------ */

/**
 * 这个列表**只读**，合并要靠用户点。
 *
 * 自动合并会软删一条作品 —— 虽然可恢复，但那是用户数据，至少该先看见
 * 「哪两条会并成一条」。所以只列出来，点了才做。
 */
const pairs = ref<any[]>([]);
const pairBusy = ref(false);
const pairNote = ref('');

async function loadPairs() {
  try {
    pairs.value = (await api.audio.pairs()) ?? [];
  } catch (e) {
    // 读不出来不该拦住整个监控页：其它功能照常
    console.warn('[monitor] 读取同名组失败', e);
    pairs.value = [];
  }
}

async function mergePair(p: any) {
  if (pairBusy.value) return;
  pairBusy.value = true;
  pairNote.value = '';
  try {
    const r = await api.audio.mergePair(p.keep.id, p.drop.id);
    if (r?.ok) {
      await loadPairs();
      emit('changed');
    } else if (r?.reason === 'hasData') {
      pairNote.value = t('mon.pairSkipData', { n: 1 });
    } else {
      pairNote.value = t('mon.pairFailed', { name: p.drop.title });
    }
  } catch {
    pairNote.value = t('mon.pairFailed', { name: p.drop.title });
  } finally {
    pairBusy.value = false;
  }
}

/** 全部合并：一组一组来，带分析/标签的那组会跳过并计入结果 */
async function mergeAllPairs() {
  if (pairBusy.value || !pairs.value.length) return;
  pairBusy.value = true;
  pairNote.value = '';
  let ok = 0;
  let skipped = 0;
  const queue = [...pairs.value];
  try {
    for (const p of queue) {
      const r = await api.audio.mergePair(p.keep.id, p.drop.id).catch(() => null);
      if (r?.ok) ok++;
      else skipped++;
    }
    await loadPairs();
    if (ok) emit('changed');
    const parts: string[] = [];
    if (ok) parts.push(t('mon.pairMerged', { n: ok }));
    if (skipped) parts.push(t('mon.pairSkipData', { n: skipped }));
    pairNote.value = parts.join(' · ');
  } finally {
    pairBusy.value = false;
  }
}

onMounted(() => {
  offChanged = api.monitor.onChanged((s: any) => apply(s));
  void refresh();
  void loadPairs();
});
onBeforeUnmount(() => offChanged?.());
</script>

<template>
  <div class="modal-mask" @click.self="emit('close')">
    <div class="modal md" role="dialog" aria-modal="true">
      <div class="md-head">
        <h3>{{ t('mon.title') }}</h3>
        <button class="chip" @click="emit('close')">{{ t('mon.close') }}</button>
      </div>

      <div class="md-body">
        <!-- 说明分两行：一整句 50 多字在 780px 里会拉成一条读不快的长行，
             拆成「它干什么」和「它不干什么」两句，各自都短 -->
        <p class="md-desc">{{ t('mon.desc') }}</p>
        <p class="md-desc">{{ t('mon.desc2') }}</p>

        <!-- 添加：优先系统对话框，也可以手打路径 -->
        <div class="md-add">
          <button class="chip primary" :disabled="busy" @click="addByPick">{{ t('mon.add') }}</button>
          <label class="md-path">
            <span class="md-path-label">{{ t('mon.pathLabel') }}</span>
            <input
              v-model="pathDraft"
              class="md-path-input"
              :placeholder="t('mon.pathPh')"
              spellcheck="false"
              @keydown.enter.prevent="addByPath"
            />
          </label>
          <button class="chip" :disabled="busy || !pathDraft.trim()" @click="addByPath">
            {{ t('mon.addByPath') }}
          </button>
        </div>

        <p v-if="err" class="md-err-box">{{ err }}</p>

        <p v-if="!snap" class="faint tiny">{{ t('import.scanning') }}</p>
        <p v-else-if="!snap.dirs.length" class="md-empty">{{ t('mon.empty') }}</p>

        <template v-else>
          <div class="md-list">
            <div v-for="d in snap.dirs" :key="d.id" class="md-row">
              <!-- 第一组：状态 + 路径 + 三个动作 -->
              <div class="md-main">
                <span class="md-dot" :class="`tone-${d.tone}`" />
                <span class="md-status" :class="`tone-${d.tone}`">{{ statusText(d) }}</span>
                <CopyPath class="md-path-text" :path="d.path" kind="dir" />
                <!-- 只读徽标：告诉用户这行目录有没有媒体路径根。不给开关，见 roots.ts 的说明 -->
                <span
                  v-if="d.root"
                  class="md-root"
                  :class="{ dead: !d.root.exists }"
                  :title="d.root.exists ? t('mon.rootHint', { path: showDir(d.root.path) }) : t('mon.rootDeadHint')"
                  >{{ d.root.exists ? t('mon.rootBadge') : t('mon.rootDead') }}</span
                >
                <span v-else class="md-root dead" :title="t('mon.rootLocalHint')">{{ t('mon.rootLocal') }}</span>
                <span class="md-acts">
                  <button class="chip" :disabled="busy" @click="toggle(d)">
                    {{ d.enabled ? t('mon.pause') : t('mon.resume') }}
                  </button>
                  <button class="chip" :disabled="busy || !d.enabled" @click="scanNow(d)">{{ t('mon.scanNow') }}</button>
                  <button class="chip quiet" :disabled="busy" @click="remove(d)">{{ t('mon.remove') }}</button>
                </span>
              </div>

              <!-- 第二组：这个目录的扫描设置与本次运行的计数 -->
              <div class="md-opts">
                <label class="md-opt">
                  <span>{{ t('mon.interval') }}</span>
                  <input
                    class="md-num"
                    inputmode="decimal"
                    spellcheck="false"
                    :value="intervalDraft[d.id] ?? Number(d.intervalMin).toFixed(1)"
                    @input="intervalDraft[d.id] = ($event.target as HTMLInputElement).value"
                    @blur="commitInterval(d)"
                    @keydown.enter.prevent="commitInterval(d)"
                  />
                  <span class="md-unit">{{ t('mon.minutes') }}</span>
                </label>
                <label class="md-opt check" :title="t('mon.scanOnStartHint')">
                  <input type="checkbox" :checked="d.scanOnStart" @change="toggleScanOnStart(d)" />
                  <span>{{ t('mon.scanOnStart') }}</span>
                </label>
                <span class="md-meta">{{ t('mon.lastScan') }} · {{ d.lastScanAt ? stamp(d.lastScanAt) : t('mon.never') }}</span>
                <span class="md-meta">{{ t('mon.counts', { a: d.added, s: d.skipped, f: d.failed }) }}</span>
                <span v-if="d.queued" class="md-meta">{{ t('mon.queued', { n: d.queued }) }}</span>
              </div>

              <p v-if="d.lastError" class="md-row-err">{{ d.lastError }}</p>
            </div>
          </div>
          <p class="faint tiny md-hint">{{ t('mon.intervalHint') }}</p>

          <!-- 重复文件：发现了才占版面，但标题常驻，用户知道这功能存在 -->
          <div class="md-dups">
            <div class="md-dups-head">
              <span class="md-dups-title" :class="{ on: dupTotal }">{{ t('mon.dups') }}</span>
              <span v-if="dupTotal" class="md-dups-count">{{ t('mon.dupCount', { n: dupTotal }) }}</span>
            </div>
            <p v-if="!dupTotal" class="faint tiny md-dups-empty">{{ t('mon.dupsEmpty') }}</p>
            <template v-else>
              <p class="faint tiny md-dups-explain">{{ t('mon.dupExplain') }}</p>
              <div v-for="dup in snap.duplicates" :key="dup.key" class="md-dup">
                <div class="md-dup-main">
                  <CopyPath class="md-dup-path" :path="dup.path" kind="file" />
                  <span class="md-dup-of">{{ t('mon.dupOf', { title: dup.existingTitle }) }}</span>
                </div>
                <!-- 它刚被建成哪件作品：四条动作都是「对这份登记」下手，得先让人看见它叫什么 -->
                <p class="md-dup-new">{{ t('mon.dupNew', { title: dup.trackTitle }) }}</p>
                <div class="md-dup-acts">
                  <button class="chip" :disabled="busy" @click="actDup(dup, 'keep')">{{ dupLabel(dup, 'keep') }}</button>
                  <button class="chip" :disabled="busy" @click="actDup(dup, 'unregister')">{{ dupLabel(dup, 'unregister') }}</button>
                  <button class="chip" :class="{ danger: pending[dup.key]?.action === 'trash' }" :disabled="busy" @click="actDup(dup, 'trash')">
                    {{ dupLabel(dup, 'trash') }}
                  </button>
                  <button class="chip" :class="{ danger: pending[dup.key]?.action === 'delete' }" :disabled="busy" @click="actDup(dup, 'delete')">
                    {{ dupLabel(dup, 'delete') }}
                  </button>
                </div>
              </div>
            </template>
          </div>

          <!-- 同名不同格式：存量里还分成两条作品的组。
               和「重复文件」同一档：都是「库里多了一条」，动作也都是对登记下手，不动文件。 -->
          <div class="md-dups">
            <div class="md-dups-head">
              <span class="md-dups-title" :class="{ on: pairs.length }">{{ t('mon.pairsTitle') }}</span>
              <span v-if="pairs.length" class="md-dups-count">{{ pairs.length }}</span>
            </div>
            <p v-if="!pairs.length" class="faint tiny md-dups-empty">{{ t('mon.pairNone') }}</p>
            <template v-else>
              <p class="faint tiny md-dups-explain">{{ t('mon.pairsNote') }}</p>
              <div v-for="p in pairs" :key="p.key" class="md-dup">
                <div class="md-dup-main">
                  <span class="md-dup-tag">{{ t('mon.pairKeeps') }}</span>
                  <CopyPath class="md-dup-path" :path="p.keep.filePath" kind="file" />
                  <span class="md-dup-of">{{ String(p.keep.format ?? '').toUpperCase() }}</span>
                </div>
                <div class="md-dup-main">
                  <span class="md-dup-tag drop">{{ t('mon.pairDrops') }}</span>
                  <CopyPath class="md-dup-path" :path="p.drop.filePath" kind="file" />
                  <span class="md-dup-of">{{ String(p.drop.format ?? '').toUpperCase() }}</span>
                </div>
                <div class="md-dup-acts">
                  <button class="chip" :disabled="pairBusy" @click="mergePair(p)">{{ t('mon.pairMerge') }}</button>
                </div>
              </div>
              <div class="md-dup-acts" style="margin-top: 6px">
                <button class="chip primary" :disabled="pairBusy" @click="mergeAllPairs">
                  {{ t('mon.pairMergeAll') }}
                </button>
                <span v-if="pairNote" class="faint tiny">{{ pairNote }}</span>
              </div>
            </template>
          </div>
        </template>
      </div>

      <div class="md-foot">
        <button class="chip" @click="openLog">{{ t('mon.openLog') }}</button>
        <span class="grow" />
        <button class="chip" @click="emit('close')">{{ t('mon.close') }}</button>
      </div>
    </div>
  </div>
</template>

<style scoped>
.modal-mask {
  position: fixed;
  inset: 0;
  z-index: 60;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}
.modal.md {
  display: flex;
  flex-direction: column;
  width: 780px;
  max-width: calc(100vw - 60px);
  height: min(640px, 86vh);
  padding: 0;
  overflow: hidden;
  background: var(--surface);
  border: 1px solid var(--line-strong);
  border-radius: 5px;
  box-shadow: var(--shadow);
}

.md-head {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 14px;
  border-bottom: 1px solid var(--line);
}
.md-head h3 {
  flex: 1;
  margin: 0;
  font-size: 13px;
  font-weight: 500;
  color: var(--text);
}

.md-body {
  flex: 1;
  min-height: 0;
  padding: 12px 14px;
  overflow: auto;
}
.md-desc {
  margin: 0;
  font-size: 11px;
  line-height: 1.7;
  color: var(--text-dim);
}
.md-desc + .md-desc {
  margin-top: 2px;
}

/* 添加行：按钮与输入框同一条基线；输入框撑满中间 */
.md-add {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 10px;
  padding-bottom: 12px;
  border-bottom: 1px solid var(--line);
}
.md-path {
  display: flex;
  flex: 1;
  align-items: center;
  gap: 6px;
  min-width: 0;
}
.md-path-label {
  flex: none;
  font-size: 11px;
  color: var(--text-faint);
}
.md-path-input {
  flex: 1;
  min-width: 0;
  height: 24px;
  padding: 0 7px;
  font-size: 11.5px;
  color: var(--text);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 3px;
}
.md-path-input::placeholder {
  /* 灰字提示路径格式：这是「说明」，不是用户输入的内容 */
  color: var(--text-faint);
  opacity: 0.85;
}
.md-path-input:focus {
  outline: none;
  border-color: var(--accent);
}

.md-err-box {
  margin: 10px 0 0;
  padding: 6px 8px;
  font-size: 11px;
  line-height: 1.5;
  color: var(--danger);
  background: color-mix(in srgb, var(--danger) 10%, transparent);
  border: 1px solid color-mix(in srgb, var(--danger) 35%, transparent);
  border-radius: 3px;
}

.md-empty {
  margin: 14px 0 0;
  font-size: 11.5px;
  line-height: 1.7;
  color: var(--text-faint);
}

.md-list {
  display: flex;
  flex-direction: column;
  gap: 6px;
  margin-top: 12px;
}
.md-row {
  padding: 8px 9px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 3px;
}

/* 第一组：状态 / 路径 / 动作，一条基线对齐 */
.md-main {
  display: flex;
  align-items: center;
  gap: 7px;
  min-width: 0;
}
.md-dot {
  flex: none;
  width: 7px;
  height: 7px;
  border-radius: 50%;
  background: currentColor;
}
.md-status {
  /* 定宽的下限：中文最长是「目录不存在」五个字，给到 5.6em 之后
     所有行的路径就共享同一条左缘。英文状态长短差得远，min-width 撑开即可对齐 */
  flex: none;
  min-width: 5.6em;
  font-size: 11.5px;
  font-weight: 500;
}
/* 媒体路径根徽标：正常是中性色，失效/仅本机用警告色。只读，不接受点击 */
.md-root {
  flex: none;
  padding: 0 5px;
  height: 15px;
  line-height: 15px;
  font-size: calc(9.5px * var(--pf, 1));
  color: var(--accent);
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 3px;
  white-space: nowrap;
  user-select: none;
}
.md-root.dead {
  color: var(--warn);
  border-color: var(--warn);
}
.md-path-text {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 11.5px;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.md-acts {
  display: flex;
  flex: none;
  gap: 4px;
}

/* 第二组：格式全部属于「这个目录怎么扫」。和上面那一组用更大的一档间距分开 */
.md-opts {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 4px 14px;
  margin-top: 9px;
  padding-top: 8px;
  border-top: 1px dashed var(--line);
}
.md-opt {
  display: flex;
  align-items: center;
  gap: 5px;
  font-size: 11px;
  color: var(--text-dim);
}
.md-opt.check {
  cursor: pointer;
}
.md-opt input[type="checkbox"] {
  /* 系统默认的蓝勾在这套主题里很扎眼，统一成主题绿 */
  accent-color: var(--accent);
  margin: 0;
}
.md-num {
  width: 54px;
  height: 22px;
  padding: 0 5px;
  font-family: var(--font-mono);
  font-size: 11px;
  text-align: right;
  color: var(--text);
  background: var(--surface);
  border: 1px solid var(--line);
  border-radius: 3px;
}
.md-num:focus {
  outline: none;
  border-color: var(--accent);
}
.md-unit {
  color: var(--text-faint);
}
.md-meta {
  font-size: 10.5px;
  color: var(--text-faint);
  font-family: var(--font-mono);
}

.md-row-err {
  margin: 8px 0 0;
  font-size: 10.5px;
  line-height: 1.5;
  color: var(--danger);
  overflow-wrap: anywhere;
}
.md-hint {
  margin: 10px 0 0;
  line-height: 1.6;
}

/* ---- 重复文件 ---- */
.md-dups {
  margin-top: 16px;
  padding-top: 10px;
  border-top: 1px solid var(--line);
}
.md-dups-head {
  display: flex;
  align-items: baseline;
  gap: 8px;
}
/* 「保留 / 并入」的标签：比路径小一档，读起来是「这两行是一对」而不是两条独立记录 */
.md-dup-tag {
  flex: none;
  min-width: 28px;
  padding: 0 4px;
  font-size: calc(9.5px * var(--pf, 1));
  line-height: 14px;
  text-align: center;
  color: var(--accent);
  border: 1px solid var(--accent);
  border-radius: 3px;
}
.md-dup-tag.drop {
  color: var(--text-dim);
  border-color: var(--line);
}

.md-dups-title {
  font-size: 11.5px;
  font-weight: 500;
  color: var(--text-dim);
}
.md-dups-title.on {
  color: var(--warn);
}
.md-dups-count {
  font-size: 10.5px;
  color: var(--warn);
}
.md-dups-empty,
.md-dups-explain {
  margin: 6px 0 0;
  line-height: 1.6;
}
.md-dup {
  margin-top: 8px;
  padding: 8px 9px;
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 3px;
}
.md-dup-main {
  display: flex;
  align-items: baseline;
  gap: 8px;
  min-width: 0;
}
.md-dup-path {
  flex: 1;
  min-width: 0;
  overflow: hidden;
  font-size: 11.5px;
  color: var(--text);
  text-overflow: ellipsis;
  white-space: nowrap;
}
.md-dup-of {
  flex: none;
  font-size: 10.5px;
  color: var(--warn);
}
.md-dup-new {
  margin: 3px 0 0;
  font-size: 10.5px;
  color: var(--text-faint);
  overflow-wrap: anywhere;
}
.md-dup-acts {
  display: flex;
  flex-wrap: wrap;
  gap: 4px;
  margin-top: 8px;
}

/* ---- 底部 ---- */
.md-foot {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 9px 14px;
  border-top: 1px solid var(--line);
}
.grow {
  flex: 1;
}

/* ---- 通用控件 ---- */
.chip {
  height: 24px;
  padding: 0 10px;
  font-size: 11px;
  color: var(--text-dim);
  white-space: nowrap;
  background: var(--surface-2);
  border: 1px solid var(--line);
  border-radius: 3px;
  cursor: pointer;
}
.chip:hover:not(:disabled) {
  color: var(--text);
  border-color: var(--line-strong);
}
.chip:disabled {
  color: var(--text-faint);
  cursor: default;
}
.chip.primary {
  color: #fff;
  background: var(--accent);
  border-color: var(--accent);
}
.chip.primary:hover:not(:disabled) {
  color: #fff;
  background: var(--accent-2);
  border-color: var(--accent-2);
}
.chip.quiet {
  color: var(--text-faint);
}
.chip.danger {
  color: #fff;
  background: var(--danger);
  border-color: var(--danger);
}
.chip.danger:hover:not(:disabled) {
  color: #fff;
  background: var(--danger-hi);
  border-color: var(--danger-hi);
}

/* 状态语义色：绿=监控中，橙=暂停/等待/扫描中，红=目录没了/没权限/失败 */
.tone-ok {
  color: var(--accent);
}
.tone-warn {
  color: var(--warn);
}
.tone-bad {
  color: var(--danger);
}
</style>
