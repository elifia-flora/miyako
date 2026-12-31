/**
 * 左侧栏的状态与交互：播放列表（数据 + 就地改名 + 右键菜单）、
 * 三块分组的内联搜索、四个分组的折叠状态。
 *
 * 从 App.vue 整组搬出来（第五步拆分）。App 仍持有当前曲目、详情等核心状态，
 * 这里只拿需要的依赖：主进程 API、元信息、删除确认框和折叠后的回调。
 */
import { computed, nextTick, ref, type Ref } from 'vue';
import { t } from '../i18n';
import { dimLabel } from '../vocabLabels';

/** 侧栏上有「内联搜索」的三块（维护组没有搜索） */
export type SideSection = 'library' | 'views' | 'vocab';

/**
 * 「全部曲目」是虚拟的一条（`__all__`），永远等于当前曲库 ——
 * 不把它写成记录，就不用维护一条永远同步不过来的列表。
 * 真正的列表存在 `data/playlists.json`（源），按 trackIds 引用曲目。
 */
export const ALL_PLAYLIST = '__all__';

export type SidebarOptions = {
  api: any;
  /** 主进程回来的元信息：视图列表（meta.views）与词表维度（meta.vocabs） */
  meta: Ref<any>;
  /** 删播放列表前问一句的确认框 */
  confirmDialog: (title: string, body: string) => Promise<boolean>;
  /** 分组展开 / 收起后调用（App 用来重算侧栏最小宽度） */
  onAfterToggle?: () => void;
};

export function useSidebar(opts: SidebarOptions) {
  const { api, meta, confirmDialog, onAfterToggle } = opts;

  /** 侧栏四块的展开 / 收起（默认全展开，状态记在本地） */
  const sideCollapsed = ref<Record<string, boolean>>(readSideCollapsed());
  function readSideCollapsed(): Record<string, boolean> {
    try {
      const raw = JSON.parse(localStorage.getItem('ma-side-collapsed') || '{}');
      return raw && typeof raw === 'object' ? raw : {};
    } catch {
      return {};
    }
  }
  function toggleSide(key: string) {
    const next = { ...sideCollapsed.value, [key]: !sideCollapsed.value[key] };
    sideCollapsed.value = next;
    try {
      localStorage.setItem('ma-side-collapsed', JSON.stringify(next));
    } catch {
      /* 隐私模式写不进去，本次会话内仍然生效 */
    }
    // 展开后多出一批文案，最小宽度要重算（折叠时只许变大，见 measureSideMinW）
    void nextTick(() => onAfterToggle?.());
  }

  /* ---------------- 播放列表 ----------------
   *
   * 「全部曲目」是虚拟的一条（`__all__`），永远等于当前曲库 ——
   * 不把它写成记录，就不用维护一条永远同步不过来的列表。
   * 真正的列表存在 `data/playlists.json`（源），按 trackIds 引用曲目。
   */
  const playlists = ref<{ id: string; name: string; trackIds: string[] }[]>([]);
  const activeList = ref<string>(ALL_PLAYLIST);

  async function loadPlaylists() {
    try {
      const doc = await api.playlists.list();
      playlists.value = Array.isArray(doc?.lists) ? doc.lists : [];
    } catch (e) {
      console.error('[playlist] 读取失败', e);
      playlists.value = [];
    }
  }

  function pickPlaylist(id: string) {
    activeList.value = id;
  }

  /**
   * 进入就地改名：聚焦 + **全选**。
   *
   * 全选是有意的：新建列表时名字是「播放列表 3」，用户想改名就直接打第一个字，
   * 那一个字会把原名整体替换掉；光标落在末尾的话只会变成「播放列表 3我的歌」。
   * 曲目行的改名也是这套（`startRename`）。
   */
  function beginPlRename(id: string) {
    const pl = playlists.value.find((x) => x.id === id);
    if (!pl) return;
    plRename.value = { id: pl.id, text: pl.name };
    void nextTick(() => {
      plRenameInput.value?.focus({ preventScroll: true });
      plRenameInput.value?.select();
    });
  }

  async function newPlaylist() {
    try {
      const doc = await api.playlists.create();
      playlists.value = Array.isArray(doc?.lists) ? doc.lists : playlists.value;
      const last = playlists.value[playlists.value.length - 1];
      if (last) {
        activeList.value = last.id;
        // 建完直接进改名态（2026-11-13 用户要求）：想改就直接打字，不想改按 Enter / 点别处走人
        beginPlRename(last.id);
      }
    } catch (e) {
      console.error('[playlist] 新建失败', e);
    }
  }

  /* ---------------- 播放列表的右键菜单 ----------------
   *
   * label 那一整行 + 每个列表项都唤得出来。菜单里必有「新建播放列表」，
   * 在具体列表上右键才有改名 / 删除。
   *
   * 位置用 `position: fixed`（侧栏是滚动容器，绝对定位会跟着滚），
   * 开之前先夹进视口 —— 否则贴着右边缘右键，菜单会有一半在窗口外面。
   */
  const plMenu = ref<null | { x: number; y: number; listId: string | null; section: SideSection }>(null);
  /** 侧栏三块的内联搜索：右键标题 → 「搜索…」才出现，Esc / × 收起 */
  const sideSearchOn = ref<Record<SideSection, boolean>>({ library: false, views: false, vocab: false });
  const sideQuery = ref<Record<SideSection, string>>({ library: '', views: '', vocab: '' });
  const sideSearchEls: Record<SideSection, HTMLInputElement | null> = { library: null, views: null, vocab: null };
  /** 正在就地改名的那一条（`null` = 没有在改名） */
  const plRename = ref<null | { id: string; text: string }>(null);
  const plRenameInput = ref<HTMLInputElement | null>(null);

  /** v-for 里的 ref 会被收成数组，用函数 ref 稳定拿单个元素 */
  function setRenameInput(el: any) {
    plRenameInput.value = (el as HTMLInputElement) ?? null;
  }
  function setSideSearchEl(section: SideSection, el: any) {
    sideSearchEls[section] = (el as HTMLInputElement) ?? null;
  }

  /** 标题关键词匹配：空查询 = 全显示；大小写不敏感，不做分词（用户要的就是「标题里有没有这几个字」） */
  function sideHit(section: SideSection, text: unknown): boolean {
    const q = sideQuery.value[section].trim().toLowerCase();
    return !q || String(text ?? '').toLowerCase().includes(q);
  }

  const filteredPlaylists = computed(() => playlists.value.filter((pl) => sideHit('library', pl.name)));
  const filteredViews = computed(() => (meta.value?.views ?? []).filter((v: any) => sideHit('views', v.name)));
  const playlistVisibleCount = computed(
    () => filteredPlaylists.value.length + (sideHit('library', t('sidebar.allTracks')) ? 1 : 0)
  );
  const vocabVisibleCount = computed(() => {
    const dims = (meta.value?.vocabs ?? []).filter((v: any) => sideHit('vocab', dimLabel(v.dim))).length;
    const fixed = [t('sidebar.chordSymbols'), t('sidebar.tempoMarkings')].filter((s) => sideHit('vocab', s)).length;
    return dims + fixed;
  });

  function openSideSearch(section: SideSection) {
    // 搜索框在组里：先展开，再把焦点放进去
    sideCollapsed.value = { ...sideCollapsed.value, [section]: false };
    sideSearchOn.value = { ...sideSearchOn.value, [section]: true };
    sideQuery.value = { ...sideQuery.value, [section]: '' };
    void nextTick(() => {
      sideSearchEls[section]?.focus();
      sideSearchEls[section]?.select();
    });
  }

  function closeSideSearch(section: SideSection) {
    sideSearchOn.value = { ...sideSearchOn.value, [section]: false };
    sideQuery.value = { ...sideQuery.value, [section]: '' };
  }

  function openPlMenu(ev: MouseEvent, listId: string | null, section: SideSection = 'library') {
    ev.preventDefault();
    ev.stopPropagation();
    const w = 190;
    // 播放列表：新建 + （列表项上）改名 / 删除 + 搜索；另外两块只有一项「搜索…」
    const h = section !== 'library' ? 34 : listId ? 142 : 76;
    const x = Math.max(4, Math.min(ev.clientX, window.innerWidth - w - 4));
    const y = Math.max(4, Math.min(ev.clientY, window.innerHeight - h - 4));
    plMenu.value = { x, y, listId, section };
  }

  function closePlMenu() {
    plMenu.value = null;
  }

  function plMenuSearch() {
    const m = plMenu.value;
    closePlMenu();
    if (m) openSideSearch(m.section);
  }

  function plMenuNew() {
    closePlMenu();
    void newPlaylist();
  }

  function plMenuRename() {
    const m = plMenu.value;
    closePlMenu();
    const pl = m?.listId ? playlists.value.find((x) => x.id === m.listId) : null;
    if (!pl) return;
    beginPlRename(pl.id);
  }

  /** Enter / 失焦都会走到这里；`plRename` 先清空，所以第二次进来什么都不做 */
  async function commitRename() {
    const r = plRename.value;
    if (!r) return;
    plRename.value = null;
    const name = String(r.text ?? '').trim();
    const cur = playlists.value.find((x) => x.id === r.id);
    if (!name || !cur || cur.name === name) return;
    try {
      const doc = await api.playlists.rename(r.id, name);
      if (Array.isArray(doc?.lists)) playlists.value = doc.lists;
    } catch (e) {
      console.error('[playlist] 改名失败', e);
    }
  }

  async function plMenuDelete() {
    const m = plMenu.value;
    closePlMenu();
    const pl = m?.listId ? playlists.value.find((x) => x.id === m.listId) : null;
    if (!pl) return;
    // 删列表是「不可撤销」的那一类（歌曲本身不动，但列表关系没了），先问一句
    const ok = await confirmDialog(
      t('sidebar.deletePlaylist'),
      t('sidebar.deletePlaylistAsk', { name: pl.name })
    );
    if (!ok) return;
    try {
      const doc = await api.playlists.remove(pl.id);
      if (Array.isArray(doc?.lists)) playlists.value = doc.lists;
      if (activeList.value === pl.id) activeList.value = ALL_PLAYLIST;
    } catch (e) {
      console.error('[playlist] 删除失败', e);
    }
  }

  /** 改名框按 Esc：放弃本次编辑（不改任何东西） */
  function cancelPlRename() {
    plRename.value = null;
  }

  return {
    playlists,
    activeList,
    loadPlaylists,
    pickPlaylist,
    newPlaylist,
    beginPlRename,
    plMenu,
    closePlMenu,
    openPlMenu,
    plMenuNew,
    plMenuRename,
    plMenuSearch,
    plMenuDelete,
    plRename,
    setRenameInput,
    commitRename,
    cancelPlRename,
    sideCollapsed,
    toggleSide,
    sideSearchOn,
    sideQuery,
    setSideSearchEl,
    sideHit,
    openSideSearch,
    closeSideSearch,
    filteredPlaylists,
    filteredViews,
    playlistVisibleCount,
    vocabVisibleCount,
  };
}
