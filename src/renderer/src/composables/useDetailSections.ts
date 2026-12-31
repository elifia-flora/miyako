/**
 * 详情面板的「模块 / 字段显隐」+ 右键菜单状态。
 *
 * 从 App.vue 里整组搬出来的第一块：只依赖当前曲目 id、详情数据、制作名单和网易云链接，
 * 不碰别的界面状态，所以能整块独立测试、独立演进而模板一行不用改。
 *
 * 状态按 trackId 记在 localStorage（`ma-detail-hidden`），换曲目各记各的，不动数据库。
 * 每个模块下再拆到字段：字段隐藏记 `模块id.字段id`，模块整块隐藏记 `模块id`；
 * 完成度（progress）是特例，默认不显示，显式写上 `+progress` 才显示。
 */
import { computed, nextTick, ref, type ComputedRef, type Ref } from 'vue';
import { t } from '../i18n';

export type DetailFieldDef = { id: string; label: string };
export type SectionState = 'on' | 'off' | 'partial';

/*
 * 为什么不做「统一结构」：档案的详略本来就不一样 —— 神鹿谣有五段调性、三个段落标签，
 * 灰ト祈リ 一个调性都没写。硬撑成同一套骨架只会到处是「—」。
 * 所以结构固定成一套**模块清单**，但每一首可以自己决定显示哪几块；
 * 状态按 trackId 记在 localStorage，换曲目各记各的，不动数据库。
 */
export const DETAIL_MODULES: { id: string; labelKey: string }[] = [
  { id: 'progress', labelKey: 'detail.progress' },
  { id: 'subtitle', labelKey: 'detail.subtitle' },
  { id: 'aliases', labelKey: 'detail.alias' },
  { id: 'moods', labelKey: 'dim.mood' },
  { id: 'meter', labelKey: 'detail.meterBpm' },
  { id: 'key', labelKey: 'detail.key' },
  { id: 'credits', labelKey: 'detail.credits' },
  { id: 'composition', labelKey: 'dim.composition' },
  { id: 'instrumentation', labelKey: 'detail.instrumentation' },
  /** 体裁与结构：夹在「谁在演奏」和「时间轴」之间 —— 先说作品是什么、怎么长，再看逐段 */
  { id: 'structure', labelKey: 'detail.structure' },
  { id: 'timeline', labelKey: 'detail.timeline' },
  { id: 'sources', labelKey: 'detail.sources' },
];

/** 右键菜单状态：坐标 + 子菜单开合 / 钉住 / 展开方向 */
export type CtxMenuState = {
  x: number;
  y: number;
  /** 当前显示子菜单的模块 id */
  openSub: string | null;
  /** 点父项或子项后钉住：不跟悬停切换，直到点菜单外 */
  pinned: boolean;
  side: 'left' | 'right';
  /** 子菜单纵向微调（防止展开后超出视口下缘） */
  subShift: number;
};

const HIDDEN_KEY = 'ma-detail-hidden';
const SUB_W = 180;

function readHidden(): Record<string, string[]> {
  try {
    const raw = JSON.parse(localStorage.getItem(HIDDEN_KEY) || '{}');
    return raw && typeof raw === 'object' ? raw : {};
  } catch {
    /* 存坏了就当没设置过，别让详情面板打不开 */
    return {};
  }
}

export type CreditRowLike = { key: string; label: string; value?: any };

export type DetailSectionsOptions = {
  /** 当前选中的曲目 id（曲目切换时各记各的显隐） */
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

  /**
   * 每个模块细分到字段（右键菜单的子菜单）。
   * 只列当前曲目真正会出现的字段：制作名单按已有条目、体裁与结构按「作品 / 乐章」
   * 分两套、没有网易云链接就不列网易云；`meter` / `bpm` 在模板里是分开的两项。
   */
  const detailFields = computed<Record<string, DetailFieldDef[]>>(() => {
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
      progress: [{ id: 'progress', label: t('detail.progress') }],
      subtitle: [{ id: 'subtitle', label: t('detail.subtitle') }],
      aliases: [{ id: 'aliases', label: t('detail.alias') }],
      moods: [{ id: 'moods', label: t('dim.mood') }],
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

  function moduleFields(id: string): DetailFieldDef[] {
    return detailFields.value[id] ?? [];
  }

  function fieldIdsOf(id: string): string[] {
    return moduleFields(id).map((f) => f.id);
  }

  const hiddenSet = computed(() => new Set(hiddenModules.value[trackId.value ?? ''] ?? []));

  /**
   * 模块勾选状态：全显示 = ✓，全隐藏 = 空，部分字段隐藏 = 方框里套方块。
   * 完成度是特例：默认不显示，显式写上 `+progress` 才显示，和其它「关掉才隐藏」相反。
   */
  function sectionState(id: string): SectionState {
    if (id === 'progress') return hiddenSet.value.has('+progress') ? 'on' : 'off';
    if (hiddenSet.value.has(id)) return 'off';
    const ids = fieldIdsOf(id);
    if (!ids.length) return 'on';
    const shown = ids.filter((f) => !hiddenSet.value.has(`${id}.${f}`)).length;
    if (shown === 0) return 'off';
    return shown === ids.length ? 'on' : 'partial';
  }

  /** 模块是否出现（全隐藏就不占版面，免得留下空标题） */
  const showSection = (id: string) => sectionState(id) !== 'off';

  /** 单个字段是否显示（所属模块整块隐藏或全关时一律不显示） */
  const showField = (modId: string, fieldId: string) => {
    if (!showSection(modId)) return false;
    if (modId === 'progress') return hiddenSet.value.has('+progress');
    if (hiddenSet.value.has(`${modId}.${fieldId}`)) return false;
    return true;
  };

  const visibleCreditRows = computed(() =>
    creditRows.value.filter((c) => showField('credits', c.key))
  );

  function writeMarks(key: string, cur: Set<string>) {
    writeHidden({ ...hiddenModules.value, [key]: [...cur] });
  }

  function toggleSection(id: string) {
    const key = trackId.value ?? '';
    const cur = new Set(hiddenModules.value[key] ?? []);
    const st = sectionState(id);
    if (id === 'progress') {
      if (st === 'on') cur.delete('+progress');
      else cur.add('+progress');
    } else if (st === 'on') {
      // 整块关掉：清掉零散的字段隐藏记录，重新勾上时恢复全部字段
      for (const f of fieldIdsOf(id)) cur.delete(`${id}.${f}`);
      cur.add(id);
    } else {
      // 半选 / 全隐藏 → 全部显示
      cur.delete(id);
      for (const f of fieldIdsOf(id)) cur.delete(`${id}.${f}`);
    }
    writeMarks(key, cur);
  }

  /** 子菜单里点一个字段：独立开关；整块隐藏时点它 = 只把这一项露出来（半选） */
  function toggleField(modId: string, fieldId: string) {
    if (modId === 'progress') {
      toggleSection('progress');
      return;
    }
    const key = trackId.value ?? '';
    const cur = new Set(hiddenModules.value[key] ?? []);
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
      // 所有字段都被单独关掉 = 整块隐藏，收回模块级标记里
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

  const ctxMenu = ref<CtxMenuState | null>(null);

  function onDetailContextMenu(e: MouseEvent) {
    // 只认「空白处」：按钮 / 输入框 / 标签 / 表格 / 标题都有自己的右键语义，
    // 在这些地方弹模块菜单会挡掉（比如将来给标签留的右键）
    const el = e.target as HTMLElement | null;
    if (el?.closest('button, input, select, textarea, a, .tag, table, .d-head h2')) return;
    // 菜单高约 320px、宽 190px：贴着窗口边右键时往里收，别被裁掉
    ctxMenu.value = {
      x: Math.max(4, Math.min(e.clientX, window.innerWidth - 200)),
      y: Math.max(4, Math.min(e.clientY, window.innerHeight - 340)),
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

  /** 打开某个模块的子菜单；钉住后只有 force（点击）才换 */
  function showSubFor(id: string, force = false) {
    const st = ctxMenu.value;
    if (!st) return;
    if (st.pinned && !force) return;
    const menuEl = document.querySelector('.detail-menu') as HTMLElement | null;
    const mr = menuEl?.getBoundingClientRect();
    const side: 'left' | 'right' = mr && window.innerWidth - mr.right >= SUB_W + 10 ? 'right' : 'left';
    if (st.openSub !== id || st.side !== side) {
      st.openSub = id;
      st.side = side;
      st.subShift = 0;
    }
    void nextTick(() => clampSubMenu());
  }

  function onModuleHover(id: string) {
    showSubFor(id);
  }

  function onModuleLeave(id: string) {
    const st = ctxMenu.value;
    if (!st || st.pinned) return;
    if (st.openSub === id) st.openSub = null;
  }

  /**
   * 点父项：
   * - 已经钉住某个子菜单时，点「别的」父项只切换子菜单并继续钉住，不动它的勾选；
   * - 再点一下当前这个父项（或菜单还没钉住时直接点）才开关模块。
   */
  function onModuleClick(id: string) {
    const st = ctxMenu.value;
    if (!st) return;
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
    toggleField(modId, fieldId);
    const st = ctxMenu.value;
    if (!st) return;
    st.pinned = true;
    showSubFor(modId, true);
  }

  function closeCtxMenu() {
    ctxMenu.value = null;
  }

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
    ctxMenu,
    onDetailContextMenu,
    onModuleHover,
    onModuleLeave,
    onModuleClick,
    onFieldClick,
    closeCtxMenu,
  };
}
