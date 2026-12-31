/**
 * 详情面板各小节组件共用的注入键：App 提供显隐与编辑两份 API，小节组件按需 inject。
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
