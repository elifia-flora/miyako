/**
 * 可以写回默认值文件的每一项。
 * `id` 是 factory-defaults.js 里的路径。`label` 或 `parts` 是界面文案键。
 */
export const FACTORY_GROUPS = [
  { id: 'look', label: 'prefs.tabLook' },
  /* 2026-12-12：波形峰值缓存的 waveMb 从「播放」搬到「文件」——
     这份分组表必须跟着改，否则工厂默认值面板按 group 过滤时会把这一项整个漏掉 */
  { id: 'file', label: 'prefs.tabFile' },
  { id: 'search', label: 'prefs.tabSearch' },
  { id: 'edit', label: 'prefs.tabEdit' },
  { id: 'play', label: 'prefs.tabPlay' },
  { id: 'win', label: 'prefs.tabWin' },
  { id: 'transport', label: 'prefs.factoryTransport' },
];

export const FACTORY_FIELDS = [
  { id: 'lang', group: 'look', label: 'prefs.language' },
  { id: 'themeMode', group: 'look', label: 'prefs.appearance' },
  { id: 'dropGlass', group: 'look', label: 'prefs.dropGlass' },
  { id: 'sideInset.light.l', group: 'look', parts: ['prefs.lightMode', 'prefs.sideInsetLeft'] },
  { id: 'sideInset.light.r', group: 'look', parts: ['prefs.lightMode', 'prefs.sideInsetRight'] },
  { id: 'sideInset.dark.l', group: 'look', parts: ['prefs.darkMode', 'prefs.sideInsetLeft'] },
  { id: 'sideInset.dark.r', group: 'look', parts: ['prefs.darkMode', 'prefs.sideInsetRight'] },
  { id: 'sideWeight', group: 'look', label: 'prefs.sideWeight' },
  { id: 'scrollbar.mode', group: 'look', label: 'prefs.scrollbar' },
  { id: 'scrollbar.near', group: 'look', label: 'prefs.sbNear' },
  { id: 'scrollbar.scroll', group: 'look', label: 'prefs.sbScroll' },
  { id: 'scrollbar.thin', group: 'look', label: 'prefs.sbThin' },
  { id: 'scrollbar.grow', group: 'look', label: 'prefs.sbGrow' },
  { id: 'scrollbar.scale', group: 'look', label: 'prefs.sbScale' },
  { id: 'scrollbar.leaveMs', group: 'look', label: 'prefs.sbLeave' },
  { id: 'scrollbar.scrollMs', group: 'look', label: 'prefs.sbScrollHold' },
  { id: 'zoom', group: 'look', label: 'prefs.zoom' },
  { id: 'panelFont.side', group: 'look', parts: ['prefs.panelFont', 'prefs.pf.side'] },
  { id: 'panelFont.library', group: 'look', parts: ['prefs.panelFont', 'prefs.pf.library'] },
  { id: 'panelFont.detail', group: 'look', parts: ['prefs.panelFont', 'prefs.pf.detail'] },
  { id: 'panelFont.grid', group: 'look', parts: ['prefs.panelFont', 'prefs.pf.grid'] },
  { id: 'panelFont.transport', group: 'look', parts: ['prefs.panelFont', 'prefs.pf.transport'] },
  { id: 'panelFont.status', group: 'look', parts: ['prefs.panelFont', 'prefs.pf.status'] },
  { id: 'libraryCols', group: 'look', label: 'menu.view.columns' },
  { id: 'progressColor.raw', group: 'look', parts: ['prefs.progressColors', 'progress.raw'] },
  { id: 'progressColor.wip', group: 'look', parts: ['prefs.progressColors', 'progress.wip'] },
  { id: 'progressColor.polish', group: 'look', parts: ['prefs.progressColors', 'progress.polish'] },
  { id: 'progressColor.done', group: 'look', parts: ['prefs.progressColors', 'progress.done'] },
  { id: 'font', group: 'look', label: 'prefs.font' },
  { id: 'tplFont', group: 'look', label: 'prefs.tplFont' },
  { id: 'numeral', group: 'look', label: 'prefs.numeral' },
  { id: 'searchNotes', group: 'search', label: 'prefs.searchNotes' },
  { id: 'followSel', group: 'edit', label: 'prefs.followSel' },
  { id: 'scrubPick', group: 'edit', label: 'prefs.scrubPick' },
  { id: 'scrubEmpty', group: 'edit', label: 'prefs.scrubClearEmpty' },
  { id: 'selAnim', group: 'edit', label: 'prefs.selAnim' },
  { id: 'pasteWarn', group: 'edit', label: 'prefs.pasteWarn' },
  { id: 'bassAutofill', group: 'edit', label: 'prefs.bassAutofill' },
  { id: 'chordAutofill', group: 'edit', label: 'prefs.chordAutofill' },
  { id: 'sposobinAutofill', group: 'edit', label: 'prefs.sposobinAutofill' },
  { id: 'undoLimit', group: 'edit', label: 'prefs.undoLimit' },
  { id: 'undoPersist', group: 'edit', label: 'prefs.undoPersist' },
  { id: 'figureStyle', group: 'edit', label: 'prefs.figure' },
  { id: 'step.coarseMs', group: 'edit', label: 'prefs.stepCoarse' },
  { id: 'step.frameMode', group: 'edit', label: 'prefs.stepFine' },
  { id: 'step.scrubOn', group: 'edit', label: 'prefs.scrubOn' },
  { id: 'step.scrubScope', group: 'edit', label: 'prefs.scrub' },
  { id: 'step.scrubMs', group: 'edit', label: 'prefs.scrubLen' },
  { id: 'step.scrubFps', group: 'edit', label: 'prefs.factoryScrubFps' },
  { id: 'step.scrubFrames', group: 'edit', label: 'prefs.factoryScrubFrames' },
  { id: 'step.scrubPriority', group: 'edit', label: 'prefs.scrubPriority' },
  { id: 'versionClick', group: 'play', label: 'prefs.versionClick' },
  { id: 'waveMb', group: 'file', label: 'prefs.waveCache' },
  { id: 'lyricsAuto', group: 'play', label: 'prefs.lyricsAuto' },
  { id: 'desktopEnable', group: 'play', label: 'prefs.desktopEnable' },
  { id: 'desktop.size', group: 'play', parts: ['prefs.desktopLyrics', 'prefs.desktopSize'] },
  { id: 'desktop.opacity', group: 'play', parts: ['prefs.desktopLyrics', 'prefs.desktopOpacity'] },
  { id: 'desktop.color', group: 'play', parts: ['prefs.desktopLyrics', 'prefs.factoryColor'] },
  { id: 'desktop.next', group: 'play', parts: ['prefs.desktopLyrics', 'prefs.desktopNext'] },
  { id: 'helpAuto', group: 'win', label: 'prefs.helpAuto' },
  { id: 'safeMode', group: 'win', label: 'prefs.safeMode' },
  { id: 'timePrimary', group: 'transport', label: 'transport.timePrimary' },
  { id: 'timeSecondary', group: 'transport', label: 'transport.timeSecondary' },
  { id: 'fps', group: 'transport', label: 'transport.fpsTitle' },
];

const FIELD_IDS = new Set(FACTORY_FIELDS.map((f) => f.id));

export function isFactoryField(id) {
  return FIELD_IDS.has(id);
}

export function hasFactoryPath(obj, id) {
  const parts = String(id).split('.');
  let cur = obj;
  for (const p of parts) {
    if (!cur || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, p)) return false;
    cur = cur[p];
  }
  return true;
}
