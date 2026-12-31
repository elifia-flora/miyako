import type { ComputedRef, InjectionKey, Ref } from 'vue';
import type { useSidebar } from './useSidebar';

/**
 * 左侧栏组件（components/SideBar.vue）的注入键。
 *
 * useSidebar() 管侧栏自己的交互状态；App 再补上模板还要用的数据和跨栏动作。
 * 子组件按需解构，不需要让 App 的模板继续摊开整块侧栏。
 */
export type SidebarHostApi = {
  sideInsetNow: ComputedRef<{ l: number; r: number }>;
  meta: Ref<any>;
  viewId: Ref<string>;
  orphans: Ref<any[]>;
  factoryDev: Ref<boolean>;
  chordQualityCount: Ref<number | null>;
  tempoMarkCount: Ref<number | null>;
  vocabDim: Ref<string | null>;
  showChordSymbols: Ref<boolean>;
  pickView: (id: string) => any;
  checkOrphans: () => any;
  openSupport: () => any;
  openFactoryPrefs: () => any;
  openDataDir: () => any;
  openTempoMarkings: () => any;
  dimLabel: (dim: string) => string;
};

export type SidebarApi = ReturnType<typeof useSidebar> & SidebarHostApi;

export const SIDEBAR: InjectionKey<SidebarApi> = Symbol('sidebar');
