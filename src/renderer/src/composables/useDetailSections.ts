/**
 * 详情面板的「模块 / 字段显隐」+ 顺序与预设 + 右键菜单状态。
 * 只依赖当前曲目 id、详情数据、制作名单和网易云链接，不碰其它界面状态。
 *
 * 显隐按 trackId 记在 localStorage（`ma-detail-hidden`），换曲目各记各的。
 * 顺序另存 `ma-detail-order`：global 是全局排序（直接拖拽改的就是它），
 * presets 是保存的预设（内置 default 与 global，自定义预设可删），
 * perTrack 是单曲覆盖（存在时该曲目拖拽/套用预设只改这份覆盖）。
 */
import { computed, nextTick, ref, watch, type ComputedRef, type Ref } from 'vue';
import { t } from '../i18n';

export type DetailFieldDef = { id: string; label: string };
export type SectionState = 'on' | 'off' | 'partial';

export const DETAIL_MODULES: { id: string; labelKey: string }[] = [
  { id: 'basic', labelKey: 'detail.basic' },
  { id: 'meter', labelKey: 'detail.meterBpm' },
  { id: 'key', labelKey: 'detail.key' },
  { id: 'credits', labelKey: 'detail.credits' },
  { id: 'composition', labelKey: 'dim.composition' },
  { id: 'instrumentation', labelKey: 'detail.instrumentation' },
  { id: 'structure', labelKey: 'detail.structure' },
  { id: 'timeline', labelKey: 'detail.timeline' },
  { id: 'sources', labelKey: 'detail.sources' },
];

const MODULE_IDS = DETAIL_MODULES.map((m) => m.id);
const MODULE_ID_SET = new Set(MODULE_IDS);
/** 「排序与预设」子菜单在 ctxMenu.openSub 里的占位 id */
export const ORDER_SUB = '__order__';

export type CtxMenuState = {
  x: number;
  y: number;
  /** 当前显示子菜单的模块 id（或 ORDER_SUB） */
  openSub: string | null;
  /** 点父项或子项后钉住：不跟悬停切换，直到点菜单外 */
  pinned: boolean;
  side: 'left' | 'right';
  /** 子菜单纵向微调（防止展开后超出视口下缘） */
  subShift: number;
};

/** 模块顺序 + 每个模块的字段顺序；空数组/缺项表示沿用默认顺序 */
export type DetailOrder = {
  modules: string[];
  fields: Record<string, string[]>;
};

type OrderStore = {
  global: DetailOrder;
  presets: Record<string, DetailOrder>;
  perTrack: Record<string, DetailOrder>;
};

export type CtxDragState = {
  kind: 'module' | 'field';
  id: string;
  modId?: string;
};

const HIDDEN_KEY = 'ma-detail-hidden';
const ORDER_KEY = 'ma-detail-order';
const SUB_W = 180;
const ORDER_SUB_W = 216;

function readHidden(): Record<string, string[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(HIDDEN_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    return {};
  }
}

function emptyOrder(): DetailOrder {
  return { modules: [], fields: {} };
}

function normalizeOrder(raw: any): DetailOrder {
  const modules = Array.isArray(raw?.modules)
    ? raw.modules.filter((x: unknown): x is string => typeof x === 'string')
    : [];
  const fields: Record<string, string[]> = {};
  if (raw?.fields && typeof raw.fields === 'object') {
    for (const [k, v] of Object.entries(raw.fields)) {
      if (Array.isArray(v)) {
        fields[k] = (v as unknown[]).filter((x): x is string => typeof x === 'string');
      }
    }
  }
  return { modules, fields };
}

function readOrderStore(): OrderStore {
  try {
    const raw = JSON.parse(localStorage.getItem(ORDER_KEY) || '{}');
    const presets: Record<string, DetailOrder> = {};
    if (raw?.presets && typeof raw.presets === 'object') {
      for (const [name, o] of Object.entries(raw.presets)) {
        if (name && name !== 'default' && name !== 'global') presets[name] = normalizeOrder(o);
      }
    }
    const perTrack: Record<string, DetailOrder> = {};
    if (raw?.perTrack && typeof raw.perTrack === 'object') {
      for (const [k, o] of Object.entries(raw.perTrack)) perTrack[k] = normalizeOrder(o);
    }
    return { global: normalizeOrder(raw?.global), presets, perTrack };
  } catch {
    /* 存坏了就当没排序过，别让详情面板打不开 */
    return { global: emptyOrder(), presets: {}, perTrack: {} };
  }
}

function cloneOrder(o: DetailOrder): DetailOrder {
  const fields: Record<string, string[]> = {};
  for (const [k, v] of Object.entries(o.fields ?? {})) {
    fields[k] = Array.isArray(v) ? [...v] : [];
  }
  return { modules: Array.isArray(o.modules) ? [...o.modules] : [], fields };
}

function cloneStore(s: OrderStore): OrderStore {
  return {
    global: cloneOrder(s.global),
    presets: Object.fromEntries(Object.entries(s.presets).map(([n, o]) => [n, cloneOrder(o)])),
    perTrack: Object.fromEntries(Object.entries(s.perTrack).map(([k, o]) => [k, cloneOrder(o)])),
  };
}

/** 旧版本里 basic 拆成四个模块，旧顺序迁移时合并成一个 basic 放回它第一次出现的位置 */
const LEGACY_BASIC_IDS = new Set(['progress', 'subtitle', 'aliases', 'moods']);
function normalizeLegacyModules(saved: string[] | undefined): string[] {
  const out: string[] = [];
  let hasBasic = false;
  for (const id of saved ?? []) {
    if (LEGACY_BASIC_IDS.has(id)) {
      if (!hasBasic) { out.push('basic'); hasBasic = true; }
      continue;
    }
    out.push(id);
  }
  return out;
}

/** 按 saved 排前，默认顺序补齐缺的；valid 之外的 id 丢弃 */
function orderIds(base: string[], saved: string[] | undefined, valid?: Set<string>): string[] {
  const out: string[] = [];
  for (const id of saved ?? []) {
    if (out.includes(id)) continue;
    if (valid && !valid.has(id)) continue;
    out.push(id);
  }
  for (const id of base) if (!out.includes(id)) out.push(id);
  return out;
}

/**
 * 只换当前出现的 id 在旧数组里的槽位，其它（例如别的曲目才有的字段）保留原位置。
 * existing 为空（还没存过顺序）时直接用 next。
 */
function composeFieldOrder(existing: string[], before: string[], next: string[]): string[] {
  if (!existing.length) return [...next];
  const present = new Set(before);
  const queue = next.slice();
  const out: string[] = [];
  for (const id of existing) {
    if (present.has(id)) {
      const pick = queue.shift();
      if (pick && !out.includes(pick)) out.push(pick);
    } else if (!out.includes(id)) {
      out.push(id);
    }
  }
  for (const id of next) if (!out.includes(id)) out.push(id);
  return out;
}

export type CreditRowLike = { key: string; label: string; value?: any };

export type DetailSectionsOptions = {
  /** 当前选中的曲目 id（曲目切换时各记各的显隐 / 顺序） */
  trackId: Ref<string | null>;
  /** 当前详情数据（只读它的 credits / parentId / tags 等字段） */
  detail: Ref<any>;
  /** 已归一化的制作名单（含档案里多出来的未知键） */
  creditRows: ComputedRef<CreditRowLike[]>;
  /** 当前曲目的网易云链接；没有链接时子菜单里不列「网易云」 */
  neteaseUrl: ComputedRef<string | null>;
};

export function useDetailSections(opts: DetailSectionsOptions) {
  const { trackId, detail, creditRows, neteaseUrl } = opts;

  const hiddenModules = ref<Record<string, string[]>>(readHidden());

  function writeHidden(next: Record<string, string[]>) {
    hiddenModules.value = next;
    try {
      localStorage.setItem(HIDDEN_KEY, JSON.stringify(next));
    } catch {
      /* 隐私模式写不进去，本次会话内仍然生效 */
    }
  }

  /** 每个模块默认的字段清单（只列当前曲目真正会出现的字段） */
  const baseDetailFields = computed<Record<string, DetailFieldDef[]>>(() => {
    const d = detail.value;
    const credits: DetailFieldDef[] = (creditRows.value.length
      ? creditRows.value
      : [{ key: 'composer', label: t('credit.composer') }]
    ).map((c) => ({ id: c.key, label: c.label }));
    const structure: DetailFieldDef[] = d?.parentId
      ? [
          { id: 'compositionType', label: t('detail.compositionType') },
          { id: 'form', label: t('detail.form') },
          { id: 'subType', label: t('detail.subType') },
          { id: 'tempoTerm', label: t('detail.tempoTerm') },
        ]
      : [
          { id: 'compositionType', label: t('detail.compositionType') },
          { id: 'form', label: t('detail.form') },
          { id: 'formNumber', label: t('detail.formNumber') },
          { id: 'opusNumber', label: t('detail.opusNumber') },
        ];
    const sources: DetailFieldDef[] = [
      ...(neteaseUrl.value ? [{ id: 'netease', label: t('detail.netease') }] : []),
      { id: 'recordings', label: t('rec.title') },
      { id: 'covers', label: t('detail.cover') },
      { id: 'lyrics', label: t('detail.lyrics') },
    ];
    return {
      basic: [
        { id: 'progress', label: t('detail.progress') },
        { id: 'subtitle', label: t('detail.subtitle') },
        { id: 'aliases', label: t('detail.alias') },
        { id: 'moods', label: t('dim.mood') },
      ],
      meter: [
        { id: 'meter', label: t('detail.meterOnly') },
        { id: 'bpm', label: t('detail.bpmOnly') },
      ],
      key: [{ id: 'keys', label: t('detail.key') }],
      credits,
      composition: [{ id: 'composition', label: t('dim.composition') }],
      instrumentation: [
        { id: 'instrumentationAbstract', label: t('detail.instrumentationAbstract') },
        { id: 'instruments', label: t('detail.instruments') },
        { id: 'instrumentTech', label: t('detail.instrumentTech') },
      ],
      structure,
      timeline: [{ id: 'timeline', label: t('detail.timeline') }],
      sources,
    };
  });

  /* ---------------- 顺序与预设 ---------------- */

  const orderStore = ref<OrderStore>(readOrderStore());

  function trackKey() {
    return trackId.value ?? '';
  }

  function writeOrderStore(next: OrderStore) {
    orderStore.value = next;
    try {
      localStorage.setItem(ORDER_KEY, JSON.stringify(next));
    } catch {
      /* 隐私模式写不进去，本次会话内仍然生效 */
    }
  }

  const hasTrackOrder = computed(() =>
    Object.prototype.hasOwnProperty.call(orderStore.value.perTrack, trackKey())
  );

  /** 当前曲目生效的已存顺序：有单曲覆盖用覆盖，否则用全局 */
  const activeSaved = computed<DetailOrder>(
    () => orderStore.value.perTrack[trackKey()] ?? orderStore.value.global
  );

  const moduleOrder = computed(() =>
    orderIds(MODULE_IDS, normalizeLegacyModules(activeSaved.value.modules), MODULE_ID_SET)
  );

  /** 按生效顺序排好的模块清单（菜单与面板都按它渲染） */
  const orderedModules = computed(() =>
    moduleOrder.value.map((id) => DETAIL_MODULES.find((m) => m.id === id)!)
  );

  /** 每个模块的字段：默认清单按生效顺序重排 */
  const detailFields = computed<Record<string, DetailFieldDef[]>>(() => {
    const base = baseDetailFields.value;
    const saved = activeSaved.value.fields ?? {};
    const out: Record<string, DetailFieldDef[]> = {};
    for (const mod of DETAIL_MODULES) {
      const list = base[mod.id] ?? [];
      const byId = new Map(list.map((f) => [f.id, f]));
      const ordered: DetailFieldDef[] = [];
      for (const id of saved[mod.id] ?? []) {
        const f = byId.get(id);
        if (f) {
          ordered.push(f);
          byId.delete(id);
        }
      }
      for (const f of list) if (byId.has(f.id)) ordered.push(f);
      out[mod.id] = ordered;
    }
    return out;
  });

  function moduleFields(id: string): DetailFieldDef[] {
    return detailFields.value[id] ?? [];
  }

  function fieldIdsOf(id: string): string[] {
    return moduleFields(id).map((f) => f.id);
  }

  /** 当前生效的完整顺序快照（含默认补齐后的 id） */
  function snapshotEffective(): DetailOrder {
    const fields: Record<string, string[]> = {};
    for (const m of DETAIL_MODULES) fields[m.id] = moduleFields(m.id).map((f) => f.id);
    return { modules: moduleOrder.value.slice(), fields };
  }

  function updateActiveOrder(fn: (order: DetailOrder) => void) {
    const next = cloneStore(orderStore.value);
    const key = trackKey();
    let target: DetailOrder;
    if (hasTrackOrder.value) {
      target = next.perTrack[key] ?? (next.perTrack[key] = emptyOrder());
    } else {
      target = next.global;
    }
    fn(target);
    writeOrderStore(next);
  }

  function moveModuleToSlot(id: string, slot: number) {
    const list = moduleOrder.value.slice();
    const from = list.indexOf(id);
    if (from < 0) return;
    let at = slot > from ? slot - 1 : slot;
    at = Math.max(0, Math.min(at, list.length - 1));
    if (at === from) return;
    list.splice(from, 1);
    list.splice(at, 0, id);
    updateActiveOrder((o) => {
      o.modules = list;
    });
  }

  function moveFieldToSlot(modId: string, fieldId: string, slot: number) {
    const before = fieldIdsOf(modId);
    const from = before.indexOf(fieldId);
    if (from < 0) return;
    let at = slot > from ? slot - 1 : slot;
    at = Math.max(0, Math.min(at, before.length - 1));
    if (at === from) return;
    const next = before.slice();
    next.splice(from, 1);
    next.splice(at, 0, fieldId);
    updateActiveOrder((o) => {
      o.fields[modId] = composeFieldOrder(o.fields[modId] ?? [], before, next);
    });
  }

  /** 勾上：给当前曲目建一份覆盖（从当前看到的顺序开始）；取消：删掉覆盖，回到全局 */
  function toggleTrackOrder() {
    const key = trackKey();
    const next = cloneStore(orderStore.value);
    if (hasTrackOrder.value) delete next.perTrack[key];
    else next.perTrack[key] = snapshotEffective();
    writeOrderStore(next);
  }

  /** 当前目标恢复默认顺序（有单曲覆盖时改覆盖，否则改全局） */
  function resetOrder() {
    updateActiveOrder((o) => {
      o.modules = [];
      o.fields = {};
    });
  }

  const presetNames = computed(() => ['default', 'global', ...Object.keys(orderStore.value.presets)]);

  function isBuiltinPreset(name: string) {
    return name === 'default' || name === 'global';
  }

  function presetLabel(name: string) {
    if (name === 'default') return t('detail.presetDefault');
    if (name === 'global') return t('detail.presetGlobal');
    return name;
  }

  function presetSource(name: string): DetailOrder | null {
    if (name === 'default') return emptyOrder();
    if (name === 'global') return orderStore.value.global;
    return orderStore.value.presets[name] ?? null;
  }

  function mergedForPreset(src: DetailOrder): DetailOrder {
    const fields: Record<string, string[]> = {};
    for (const m of DETAIL_MODULES) {
      const base = (baseDetailFields.value[m.id] ?? []).map((f) => f.id);
      fields[m.id] = orderIds(base, src.fields?.[m.id]);
    }
    return { modules: orderIds(MODULE_IDS, normalizeLegacyModules(src.modules), MODULE_ID_SET), fields };
  }

  function presetActive(name: string) {
    const src = presetSource(name);
    if (!src) return false;
    const want = mergedForPreset(src);
    const cur = snapshotEffective();
    if (want.modules.join('\n') !== cur.modules.join('\n')) return false;
    return DETAIL_MODULES.every(
      (m) => (want.fields[m.id] ?? []).join('\n') === (cur.fields[m.id] ?? []).join('\n')
    );
  }

  /** 套用预设：有单曲覆盖就只改覆盖（当前画面立刻切换），否则改全局 */
  function applyPreset(name: string) {
    const src = presetSource(name);
    if (!src) return;
    const snap = cloneOrder(src);
    updateActiveOrder((o) => {
      o.modules = snap.modules;
      o.fields = snap.fields;
    });
  }

  function savePreset(raw: string): boolean {
    const name = raw.trim();
    if (!name || isBuiltinPreset(name)) return false;
    const next = cloneStore(orderStore.value);
    next.presets[name] = snapshotEffective();
    writeOrderStore(next);
    return true;
  }

  function deletePreset(name: string) {
    if (isBuiltinPreset(name) || !orderStore.value.presets[name]) return;
    const next = cloneStore(orderStore.value);
    delete next.presets[name];
    writeOrderStore(next);
  }

  const presetEditing = ref(false);
  const presetDraft = ref('');
  const presetInputEl = ref<HTMLInputElement | null>(null);

  function startSavePreset() {
    presetEditing.value = true;
    presetDraft.value = '';
    void nextTick(() => {
      presetInputEl.value?.focus();
      void nextTick(() => clampSubMenu());
    });
  }

  function commitSavePreset() {
    if (!presetEditing.value) return;
    const name = presetDraft.value.trim();
    if (name) savePreset(name);
    presetEditing.value = false;
    presetDraft.value = '';
  }

  function cancelSavePreset() {
    presetEditing.value = false;
    presetDraft.value = '';
  }

  /* ---------------- 显隐 ---------------- */

  const hiddenSet = computed(() => new Set(hiddenModules.value[trackId.value ?? ''] ?? []));

  const BASIC_FIELDS = ['progress', 'subtitle', 'aliases', 'moods'];

  /** basic 的字段隐藏：progress 是特例（默认不显示，写上 +progress 才显示） */
  function basicFieldHidden(cur: Set<string>, fieldId: string): boolean {
    if (fieldId === 'progress') return !cur.has('+progress');
    return cur.has(`basic.${fieldId}`) || cur.has(fieldId) || cur.has(`${fieldId}.${fieldId}`);
  }

  function fieldHidden(cur: Set<string>, modId: string, fieldId: string): boolean {
    if (modId === 'basic') {
      if (cur.has('basic')) return true;
      return basicFieldHidden(cur, fieldId);
    }
    if (cur.has(modId)) return true;
    return cur.has(`${modId}.${fieldId}`);
  }

  function clearBasicMarks(cur: Set<string>) {
    cur.delete('basic');
    cur.delete('+progress');
    for (const f of BASIC_FIELDS) {
      cur.delete(`basic.${f}`);
      cur.delete(f);
      cur.delete(`${f}.${f}`);
    }
  }

  function sectionState(id: string): SectionState {
    const cur = hiddenSet.value;
    if (id === 'basic') {
      if (cur.has('basic')) return 'off';
      const ids = fieldIdsOf('basic');
      if (!ids.length) return 'on';
      const shown = ids.filter((f) => !basicFieldHidden(cur, f)).length;
      if (shown === 0) return 'off';
      return shown === ids.length ? 'on' : 'partial';
    }
    if (cur.has(id)) return 'off';
    const ids = fieldIdsOf(id);
    if (!ids.length) return 'on';
    const shown = ids.filter((f) => !cur.has(`${id}.${f}`)).length;
    if (shown === 0) return 'off';
    return shown === ids.length ? 'on' : 'partial';
  }

  /** 模块是否出现（全隐藏就不占版面，免得留下空标题） */
  const showSection = (id: string) => sectionState(id) !== 'off';

  /** 单个字段是否显示（所属模块整块隐藏或全关时一律不显示） */
  const showField = (modId: string, fieldId: string) => {
    if (!showSection(modId)) return false;
    return !fieldHidden(hiddenSet.value, modId, fieldId);
  };

  const visibleCreditRows = computed(() => {
    const byKey = new Map(creditRows.value.map((c) => [c.key, c]));
    const out: CreditRowLike[] = [];
    for (const f of moduleFields('credits')) {
      const c = byKey.get(f.id);
      if (c && showField('credits', c.key)) {
        out.push(c);
        byKey.delete(c.key);
      }
    }
    for (const c of byKey.values()) if (showField('credits', c.key)) out.push(c);
    return out;
  });

  function writeMarks(key: string, cur: Set<string>) {
    writeHidden({ ...hiddenModules.value, [key]: [...cur] });
  }

  function toggleSection(id: string) {
    const key = trackId.value ?? '';
    const cur = new Set(hiddenModules.value[key] ?? []);
    const st = sectionState(id);
    if (id === 'basic') {
      if (st === 'on') {
        clearBasicMarks(cur);
        cur.add('basic');
      } else {
        clearBasicMarks(cur);
        cur.add('+progress');
      }
    } else if (st === 'on') {
      for (const f of fieldIdsOf(id)) cur.delete(`${id}.${f}`);
      cur.add(id);
    } else {
      cur.delete(id);
      for (const f of fieldIdsOf(id)) cur.delete(`${id}.${f}`);
    }
    writeMarks(key, cur);
  }

  /** 子菜单里点一个字段：独立开关；整块隐藏时点它 = 只把这一项露出来（半选） */
  function toggleField(modId: string, fieldId: string) {
    const key = trackId.value ?? '';
    const cur = new Set(hiddenModules.value[key] ?? []);
    if (modId === 'basic') {
      const fields = fieldIdsOf('basic');
      if (cur.has('basic')) {
        cur.delete('basic');
        for (const f of BASIC_FIELDS) {
          cur.delete(`basic.${f}`);
          if (f !== 'progress') {
            cur.delete(f);
            cur.delete(`${f}.${f}`);
          }
        }
        if (fieldId === 'progress') {
          cur.add('+progress');
        } else {
          cur.delete('+progress');
          for (const f of fields) {
            if (f !== 'progress' && f !== fieldId) cur.add(`basic.${f}`);
          }
        }
      } else if (fieldId === 'progress') {
        if (cur.has('+progress')) cur.delete('+progress');
        else cur.add('+progress');
      } else {
        const wasHidden = basicFieldHidden(cur, fieldId);
        cur.delete(`basic.${fieldId}`);
        cur.delete(fieldId);
        cur.delete(`${fieldId}.${fieldId}`);
        if (!wasHidden) cur.add(`basic.${fieldId}`);
      }
      if (fields.length && fields.every((f) => basicFieldHidden(cur, f))) {
        clearBasicMarks(cur);
        cur.add('basic');
      }
      writeMarks(key, cur);
      return;
    }
    const fields = fieldIdsOf(modId);
    if (cur.has(modId)) {
      cur.delete(modId);
      for (const f of fields) {
        if (f === fieldId) cur.delete(`${modId}.${f}`);
        else cur.add(`${modId}.${f}`);
      }
    } else {
      const mark = `${modId}.${fieldId}`;
      if (cur.has(mark)) cur.delete(mark);
      else cur.add(mark);
      if (fields.length && fields.every((f) => cur.has(`${modId}.${f}`))) {
        for (const f of fields) cur.delete(`${modId}.${f}`);
        cur.add(modId);
      }
    }
    writeMarks(key, cur);
  }

  function resetSections() {
    const key = trackId.value ?? '';
    writeHidden({ ...hiddenModules.value, [key]: ['+progress'] });
  }

  /* ---------------- 右键菜单 ---------------- */

  const ctxMenu = ref<CtxMenuState | null>(null);
  const ctxDrag = ref<CtxDragState | null>(null);

  function onDetailContextMenu(e: MouseEvent) {
    const el = e.target as HTMLElement | null;
    if (el?.closest('button, input, select, textarea, a, .tag, table, .d-head h2')) return;
    endDragWatch();
    presetEditing.value = false;
    presetDraft.value = '';
    ctxMenu.value = {
      x: Math.max(4, Math.min(e.clientX, window.innerWidth - 200)),
      y: Math.max(4, Math.min(e.clientY, window.innerHeight - 380)),
      openSub: null,
      pinned: false,
      side: 'left',
      subShift: 0,
    };
  }

  /** 子菜单展开后量一次：下方放不下就往回抬，贴住视口下缘以内 */
  function clampSubMenu() {
    const st = ctxMenu.value;
    if (!st || !st.openSub) return;
    const sub = document.querySelector('.detail-menu .ctx-sub') as HTMLElement | null;
    if (!sub) return;
    const sr = sub.getBoundingClientRect();
    const vh = window.innerHeight;
    let dy = 0;
    if (sr.bottom > vh - 8) dy -= sr.bottom - (vh - 8);
    if (sr.top + dy < 8) dy += 8 - (sr.top + dy);
    if (Math.abs(dy) > 0.5) st.subShift += dy;
  }

  /** 打开某个模块（或 ORDER_SUB）的子菜单；钉住后只有 force（点击）才换 */
  function showSubFor(id: string, force = false) {
    const st = ctxMenu.value;
    if (!st) return;
    if (st.pinned && !force) return;
    const menuEl = document.querySelector('.detail-menu') as HTMLElement | null;
    const mr = menuEl?.getBoundingClientRect();
    const needW = id === ORDER_SUB ? ORDER_SUB_W : SUB_W;
    const side: 'left' | 'right' = mr && window.innerWidth - mr.right >= needW + 10 ? 'right' : 'left';
    if (st.openSub !== id || st.side !== side) {
      st.openSub = id;
      st.side = side;
      st.subShift = 0;
      if (id !== ORDER_SUB) {
        presetEditing.value = false;
        presetDraft.value = '';
      }
    }
    void nextTick(() => clampSubMenu());
  }

  function onModuleHover(id: string) {
    if (ctxDrag.value) return;
    showSubFor(id);
  }

  function onModuleLeave(id: string) {
    const st = ctxMenu.value;
    if (!st || st.pinned || ctxDrag.value) return;
    if (st.openSub === id) st.openSub = null;
  }

  function openOrderMenu() {
    const st = ctxMenu.value;
    if (!st) return;
    st.pinned = true;
    showSubFor(ORDER_SUB, true);
  }

  /**
   * 点父项：
   * - 已经钉住某个子菜单时，点「别的」父项只切换子菜单并继续钉住，不动它的勾选；
   * - 再点一下当前这个父项（或菜单还没钉住时直接点）才开关模块。
   */
  function onModuleClick(id: string) {
    const st = ctxMenu.value;
    if (!st || ctxDrag.value) return;
    if (st.pinned && st.openSub !== id) {
      showSubFor(id, true);
      return;
    }
    toggleSection(id);
    st.pinned = true;
    showSubFor(id, true);
  }

  /** 点子菜单项：切单个字段，子菜单保持钉住 */
  function onFieldClick(modId: string, fieldId: string) {
    if (ctxDrag.value) return;
    toggleField(modId, fieldId);
    const st = ctxMenu.value;
    if (!st) return;
    st.pinned = true;
    showSubFor(modId, true);
  }

  function closeCtxMenu() {
    endDragWatch();
    presetEditing.value = false;
    presetDraft.value = '';
    ctxMenu.value = null;
  }

  /* ---------------- 菜单里拖拽排序 ---------------- */

  let dragMoveHandler: ((ev: PointerEvent) => void) | null = null;
  let dragUpHandler: ((ev: PointerEvent) => void) | null = null;

  function endDragWatch() {
    if (dragMoveHandler) window.removeEventListener('pointermove', dragMoveHandler);
    if (dragUpHandler) {
      window.removeEventListener('pointerup', dragUpHandler);
      window.removeEventListener('pointercancel', dragUpHandler);
    }
    dragMoveHandler = null;
    dragUpHandler = null;
    if (ctxDrag.value) ctxDrag.value = null;
    document.body.classList.remove('ctx-drag-active');
  }

  /** 拖完松手会紧跟一个 click：吞掉它，别把拖拽当成点选开关 */
  function swallowNextClick() {
    const swallow = (ev: MouseEvent) => {
      ev.stopPropagation();
      ev.preventDefault();
      document.removeEventListener('click', swallow, true);
    };
    document.addEventListener('click', swallow, true);
    window.setTimeout(() => document.removeEventListener('click', swallow, true), 100);
  }

  function dropSlotAt(kind: 'module' | 'field', clientY: number): number | null {
    const sel =
      kind === 'module'
        ? '.detail-menu > .ctx-row.mod-row'
        : '.detail-menu .ctx-sub.mod-sub .ctx-field';
    const rows = Array.from(document.querySelectorAll(sel));
    if (!rows.length) return null;
    let slot = rows.length;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i].getBoundingClientRect();
      if (clientY < r.top + r.height / 2) {
        slot = i;
        break;
      }
    }
    return slot;
  }

  function beginDragWatch(ev: PointerEvent, kind: 'module' | 'field', id: string, modId?: string) {
    if (ev.button !== 0) return;
    endDragWatch();
    const startX = ev.clientX;
    const startY = ev.clientY;
    let active = false;
    dragMoveHandler = (e: PointerEvent) => {
      if (!active) {
        if (Math.hypot(e.clientX - startX, e.clientY - startY) < 5) return;
        active = true;
        ctxDrag.value = kind === 'module' ? { kind, id } : { kind, id, modId };
        document.body.classList.add('ctx-drag-active');
        const st = ctxMenu.value;
        if (st) {
          if (kind === 'module') {
            st.openSub = null;
            st.pinned = false;
          } else {
            st.pinned = true;
          }
        }
        presetEditing.value = false;
        presetDraft.value = '';
      }
      e.preventDefault();
      const slot = dropSlotAt(kind, e.clientY);
      if (slot == null) return;
      if (kind === 'module') moveModuleToSlot(id, slot);
      else if (modId) moveFieldToSlot(modId, id, slot);
    };
    dragUpHandler = () => {
      endDragWatch();
      if (active) swallowNextClick();
    };
    window.addEventListener('pointermove', dragMoveHandler);
    window.addEventListener('pointerup', dragUpHandler);
    window.addEventListener('pointercancel', dragUpHandler);
  }

  function dragModuleDown(id: string, ev: PointerEvent) {
    beginDragWatch(ev, 'module', id);
  }

  function dragFieldDown(modId: string, fieldId: string, ev: PointerEvent) {
    beginDragWatch(ev, 'field', fieldId, modId);
  }

  watch(ctxMenu, (v) => {
    if (!v) {
      endDragWatch();
      presetEditing.value = false;
      presetDraft.value = '';
    }
  });

  return {
    detailFields,
    moduleFields,
    sectionState,
    showSection,
    showField,
    visibleCreditRows,
    toggleSection,
    toggleField,
    resetSections,
    moduleOrder,
    orderedModules,
    hasTrackOrder,
    toggleTrackOrder,
    resetOrder,
    presetNames,
    presetLabel,
    isBuiltinPreset,
    presetActive,
    applyPreset,
    deletePreset,
    presetEditing,
    presetDraft,
    presetInputEl,
    startSavePreset,
    commitSavePreset,
    cancelSavePreset,
    ctxMenu,
    ctxDrag,
    onDetailContextMenu,
    onModuleHover,
    onModuleLeave,
    onModuleClick,
    onFieldClick,
    openOrderMenu,
    dragModuleDown,
    dragFieldDown,
    closeCtxMenu,
  };
}
