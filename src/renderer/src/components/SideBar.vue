<script setup lang="ts">
/**
 * 左侧栏：曲库（播放列表）/ 视图 / 词表 / 维护 四组。
 *
 * 模板、样式和交互整体从 App.vue 搬出来（第五步拆分）。数据和动作由 App 通过
 * SIDEBAR 注入提供：分组折叠与搜索、播放列表改名在 useSidebar() 里；
 * 曲目列表筛选用的 activeList / playlists 仍由 App 持有，并通过同一份上下文共享。
 */
import { computed, inject } from 'vue';
import { t } from '../i18n';
import { ALL_PLAYLIST } from '../composables/useSidebar';
import { SIDEBAR } from '../composables/sidebarContext';

const {
  sideInsetNow,
  sideCollapsed,
  toggleSide,
  openPlMenu,
  sideSearchOn,
  sideQuery,
  setSideSearchEl,
  closeSideSearch,
  sideHit,
  activeList,
  pickPlaylist,
  meta,
  filteredPlaylists,
  filteredViews,
  playlistVisibleCount,
  vocabVisibleCount,
  plRename,
  setRenameInput,
  commitRename,
  cancelPlRename,
  viewId,
  pickView,
  dimLabel,
  chordQualityCount,
  tempoMarkCount,
  vocabDim,
  showChordSymbols,
  factoryDev,
  orphans,
  checkOrphans,
  openSupport,
  openFactoryPrefs,
  openDataDir,
  openTempoMarkings,
} = inject(SIDEBAR)!;

/*
 * v-model 绑在 computed 上：从注入对象里解构出来的 ref 在模板里只读更稳妥，
 * 写入统一走 setter（就地改名、三块内联搜索词）。
 */
const renameText = computed({
  get: () => plRename.value?.text ?? '',
  set: (v: string) => {
    if (plRename.value) plRename.value.text = v;
  },
});
const libraryQuery = computed({
  get: () => sideQuery.value.library,
  set: (v: string) => {
    sideQuery.value.library = v;
  },
});
const viewsQuery = computed({
  get: () => sideQuery.value.views,
  set: (v: string) => {
    sideQuery.value.views = v;
  },
});
const vocabQuery = computed({
  get: () => sideQuery.value.vocab,
  set: (v: string) => {
    sideQuery.value.vocab = v;
  },
});

function setVocabDim(dim: string) {
  vocabDim.value = dim;
}
function openChordSymbols() {
  showChordSymbols.value = true;
}
</script>

<template>
    <aside
      class="sidebar"
      data-help-region="sidebar"
      :style="{ '--side-inset-l': sideInsetNow.l + 'px', '--side-inset-r': sideInsetNow.r + 'px' }"
    >
      <!-- 四块都能折叠：标题整行是开关，默认全展开。
           造型照 Obsidian 的侧栏：**chevron 在文字左边**（收起的角尖朝右、展开朝下），
           子项有明确缩进 + 左边一条竖线（树线），不用实心三角。 -->
      <button
        class="side-h side-toggle"
        :title="t('sidebar.toggle')"
        @click="toggleSide('library')"
        @contextmenu.prevent.stop="openPlMenu($event, null)"
      >
        <svg class="side-chev" :class="{ open: !sideCollapsed.library }" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M4.5 2.5 L8 6 L4.5 9.5" />
      </svg>
        <span class="side-title">{{ t('sidebar.library') }}</span>
      </button>
      <div v-if="!sideCollapsed.library" class="side-group">
        <!-- 右键标题 →「搜索播放列表」才出现；输入即过滤标题，Esc / × 收起 -->
        <div v-if="sideSearchOn.library" class="side-search">
          <input
            :ref="(el) => setSideSearchEl('library', el)"
            v-model="libraryQuery"
            class="side-search-input"
            :placeholder="t('sidebar.searchPlaylistsPh')"
            @dblclick.stop
            @keydown.esc.prevent="closeSideSearch('library')"
          />
          <button class="side-search-x" :title="t('sidebar.searchClose')" @click="closeSideSearch('library')">×</button>
        </div>
        <button
          v-if="sideHit('library', t('sidebar.allTracks'))"
          class="side-i"
          :class="{ on: activeList === ALL_PLAYLIST }"
          @click="pickPlaylist(ALL_PLAYLIST)"
          @contextmenu.prevent.stop="openPlMenu($event, null)"
        >
          <span class="side-label">{{ t('sidebar.allTracks') }}</span>
          <em class="num">{{ meta?.trackCount ?? 0 }}</em>
        </button>
        <template v-for="pl in filteredPlaylists" :key="pl.id">
          <!-- 改名就地改：不弹输入框，改完 Enter / 失焦即落盘 -->
          <span v-if="plRename?.id === pl.id" class="side-i side-rename">
            <input
              :ref="setRenameInput"
              v-model="renameText"
              class="rename-input"
              @dblclick.stop
              @keydown.enter.prevent="commitRename()"
              @keydown.esc.prevent="cancelPlRename()"
              @blur="commitRename()"
            />
          </span>
          <button
            v-else
            class="side-i"
            :class="{ on: activeList === pl.id }"
            :title="pl.name"
            @click="pickPlaylist(pl.id)"
            @contextmenu.prevent.stop="openPlMenu($event, pl.id)"
          >
            <span class="side-name">{{ pl.name }}</span>
            <em class="num">{{ pl.trackIds.length }}</em>
          </button>
        </template>
        <div v-if="sideSearchOn.library && !playlistVisibleCount" class="side-empty">
          {{ t('sidebar.searchEmpty') }}
        </div>
      </div>

      <button
        class="side-h side-toggle"
        :title="t('sidebar.toggle')"
        @click="toggleSide('views')"
        @contextmenu.prevent.stop="openPlMenu($event, null, 'views')"
      >
        <svg class="side-chev" :class="{ open: !sideCollapsed.views }" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M4.5 2.5 L8 6 L4.5 9.5" />
      </svg>
        <span class="side-title">{{ t('sidebar.views') }}</span>
      </button>
      <div v-if="!sideCollapsed.views" class="side-group">
        <div v-if="sideSearchOn.views" class="side-search">
          <input
            :ref="(el) => setSideSearchEl('views', el)"
            v-model="viewsQuery"
            class="side-search-input"
            :placeholder="t('sidebar.searchViewsPh')"
            @dblclick.stop
            @keydown.esc.prevent="closeSideSearch('views')"
          />
          <button class="side-search-x" :title="t('sidebar.searchClose')" @click="closeSideSearch('views')">×</button>
        </div>
        <button
          v-for="v in filteredViews"
          :key="v.id"
          class="side-i"
          :class="{ on: viewId === v.id }"
          @click="pickView(v.id)"
        >
          <span class="side-label">{{ v.name }}</span>
          <em class="num">{{ v.lanes.length }}</em>
        </button>
        <div v-if="sideSearchOn.views && !filteredViews.length" class="side-empty">
          {{ t('sidebar.searchEmpty') }}
        </div>
      </div>

      <button
        class="side-h side-toggle"
        :title="t('sidebar.toggle')"
        @click="toggleSide('vocab')"
        @contextmenu.prevent.stop="openPlMenu($event, null, 'vocab')"
      >
        <svg class="side-chev" :class="{ open: !sideCollapsed.vocab }" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M4.5 2.5 L8 6 L4.5 9.5" />
      </svg>
        <span class="side-title">
          {{ t('sidebar.vocab') }}
          <span class="faint">{{ t('sidebar.vocabSource') }}</span>
        </span>
      </button>
      <div v-if="!sideCollapsed.vocab" class="side-group">
        <div v-if="sideSearchOn.vocab" class="side-search">
          <input
            :ref="(el) => setSideSearchEl('vocab', el)"
            v-model="vocabQuery"
            class="side-search-input"
            :placeholder="t('sidebar.searchVocabPh')"
            @dblclick.stop
            @keydown.esc.prevent="closeSideSearch('vocab')"
          />
          <button class="side-search-x" :title="t('sidebar.searchClose')" @click="closeSideSearch('vocab')">×</button>
        </div>
        <!-- 点一行就是打开这一维度的词表编辑器：普通用户不用碰 JSON -->
        <template v-for="v in meta?.vocabs ?? []" :key="v.dim">
          <button
            v-if="sideHit('vocab', dimLabel(v.dim))"
            class="side-row"
            :title="t('sidebar.vocabEdit')"
            @click="setVocabDim(v.dim)"
          >
            <span class="side-label">{{ dimLabel(v.dim) }}</span><span class="num faint">{{ v.count }}</span>
          </button>
        </template>
        <!-- 和弦符号补全词表：不是标签维度，所以不跟上面一批混在一起 -->
        <button
          v-if="sideHit('vocab', t('sidebar.chordSymbols'))"
          class="side-row"
          :title="t('sidebar.chordSymbolsEdit')"
          @click="openChordSymbols()"
        >
          <span class="side-label">{{ t('sidebar.chordSymbols') }}</span
          ><span class="num faint">{{ chordQualityCount ?? '—' }}</span>
        </button>
        <!-- 速度术语：乐章标题补全的一半（另一半是体裁，走上面的词表编辑器） -->
        <button
          v-if="sideHit('vocab', t('sidebar.tempoMarkings'))"
          class="side-row"
          :title="t('sidebar.tempoMarkingsEdit')"
          @click="openTempoMarkings()"
        >
          <span class="side-label">{{ t('sidebar.tempoMarkings') }}</span
          ><span class="num faint">{{ tempoMarkCount ?? '—' }}</span>
        </button>
        <div v-if="sideSearchOn.vocab && !vocabVisibleCount" class="side-empty">
          {{ t('sidebar.searchEmpty') }}
        </div>
      </div>

      <button class="side-h side-toggle" :title="t('sidebar.toggle')" @click="toggleSide('maintenance')">
        <svg class="side-chev" :class="{ open: !sideCollapsed.maintenance }" viewBox="0 0 12 12" aria-hidden="true">
        <path d="M4.5 2.5 L8 6 L4.5 9.5" />
      </svg>
        <span class="side-title">{{ t('menu.maintenance') }}</span>
      </button>
      <div v-if="!sideCollapsed.maintenance" class="side-group">
        <button class="side-i" @click="checkOrphans">
          <span class="side-label">{{ t('sidebar.orphans') }}</span>
          <em v-if="orphans.length" class="warn num">{{ orphans.length }}</em>
        </button>
        <button class="side-i" @click="openDataDir()">
          <span class="side-label">{{ t('sidebar.openData') }}</span>
        </button>
        <!-- 帮助作者也是帮助：完全自愿，不影响任何功能 -->
        <button class="side-i" @click="openSupport()">
          <span class="side-label">{{ t('sidebar.support') }}</span>
        </button>
        <button v-if="factoryDev" class="side-i" @click="openFactoryPrefs()">
          <span class="side-label">{{ t('sidebar.factoryDefaults') }}</span>
        </button>
      </div>
    </aside>
</template>
