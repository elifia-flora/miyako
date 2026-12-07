/**
 * 渲染层里「路径怎么显示」的唯一出口。
 *
 * 所有把路径放到界面上的地方都走这里，不要再写 `p.replace(/\//g, '\\')`：
 * 一处漏改就是一条 `/`，用户复制去 Everything 就搜不到。
 */
import { displayDir, displayPath, isUrl } from '@shared/paths.js';

/** 平台由 preload 注入（`process.platform`）。取不到时按非 Windows 处理，宁可少转不可错转 */
const platform = String((window as any)?.api?.platform ?? '');

export const isWindows = platform === 'win32';

/** 文件 / 任意路径的显示形态 */
export function showPath(p: string | null | undefined): string {
  return displayPath(String(p ?? ''), { platform });
}

/** 目录的显示形态（末尾补分隔符） */
export function showDir(p: string | null | undefined): string {
  return displayDir(String(p ?? ''), { platform });
}

export { isUrl };
