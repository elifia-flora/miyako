/**
 * 详情面板各小节组件共用的注入键。
 *
 * 小节组件不直接依赖 App.vue 的一堆状态：由 App 在 setup 里提供两份 API，
 * 子组件按需 inject。这样 App 模板只剩排列小节，子组件内部自己拿显隐 / 编辑能力。
 */
import type { InjectionKey } from 'vue';
import type { useDetailSections } from './useDetailSections';
import type { useDetailEdit } from './useDetailEdit';

export type DetailSectionsApi = ReturnType<typeof useDetailSections>;
export type DetailEditApi = ReturnType<typeof useDetailEdit>;

/** 模块 / 字段显隐：showSection / showField / sectionState … */
export const DETAIL_SECTIONS: InjectionKey<DetailSectionsApi> = Symbol('detailSections');
/** 就地编辑：editField / editDraft / startEdit / commitOnEnter … */
export const DETAIL_EDIT: InjectionKey<DetailEditApi> = Symbol('detailEdit');
