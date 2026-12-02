/**
 * 选项页关着也要能把勾过的项写回默认值文件。
 * 自动同步的开关和项目记在 localStorage，这边每次变更都重读。
 */
import { FACTORY_DEFAULTS } from '@shared/factory-defaults.js';
import { getFactoryPath, mergeFactory, patchFromFields } from '@shared/factory-file.js';

const STORE = 'ma-factory-sync';

function selection() {
  try {
    const raw = JSON.parse(localStorage.getItem(STORE) || '{}');
    return {
      auto: raw.auto === true,
      keys: Array.isArray(raw.autoKeys) ? raw.autoKeys.map(String) : [],
    };
  } catch {
    return { auto: false, keys: [] };
  }
}

let writing = false;
let pending: Record<string, unknown> | null = null;

export async function writeFactoryPatch(patch: Record<string, unknown>) {
  if (!Object.keys(patch).length) return { ok: false, code: 'empty' };
  pending = pending ? (mergeFactory(pending, patch) as Record<string, unknown>) : patch;
  if (writing) return { ok: true, queued: true };
  writing = true;
  let last: any = { ok: false };
  try {
    while (pending) {
      const next = pending;
      pending = null;
      last = await (window as any).api.factory.patch(next);
    }
  } finally {
    writing = false;
  }
  return last;
}

export function syncFactorySnapshot(now: Record<string, any>, prev: Record<string, any> | undefined) {
  if (!prev) return;
  const { auto, keys } = selection();
  if (!auto) return;
  const ids = keys.filter((id: string) => JSON.stringify(getFactoryPath(now, id)) !== JSON.stringify(getFactoryPath(prev, id)));
  if (!ids.length) return;
  const { patch } = patchFromFields(ids, now);
  void writeFactoryPatch(patch as Record<string, unknown>);
}

function lsBool(key: string, dflt: boolean) {
  try {
    const v = localStorage.getItem(key);
    if (v === '1') return true;
    if (v === '0') return false;
  } catch {
    /* 用默认 */
  }
  return dflt;
}

/** 网格右键、播放条改的那些项不在选项页的响应式数据里，靠这条事件补上。 */
export function onFactoryPrefsEvent(ev: Event) {
  const { auto, keys } = selection();
  if (!auto) return;
  const key = (ev as CustomEvent).detail?.key;
  const want = new Set(keys);
  if (key === 'timePrefs') {
    const patch: Record<string, unknown> = {};
    try {
      const primary = localStorage.getItem('ma-time-primary');
      const secondary = localStorage.getItem('ma-time-secondary');
      const fps = Number(localStorage.getItem('ma-fps'));
      if (want.has('timePrimary') && (primary === 'bars' || primary === 'timecode' || primary === 'ms')) patch.timePrimary = primary;
      if (want.has('timeSecondary') && (secondary === 'bars' || secondary === 'timecode' || secondary === 'ms')) patch.timeSecondary = secondary;
      if (want.has('fps') && [24, 25, 30, 50, 60].includes(fps)) patch.fps = fps;
    } catch {
      /* 读不到就不写 */
    }
    void writeFactoryPatch(patch);
    return;
  }
  const boolKey: Record<string, [string, boolean]> = {
    bassAutofill: ['ma-bass-autofill', FACTORY_DEFAULTS.bassAutofill],
    chordAutofill: ['ma-chord-autofill', FACTORY_DEFAULTS.chordAutofill],
    sposobinAutofill: ['ma-sposobin-autofill', FACTORY_DEFAULTS.sposobinAutofill],
    pasteWarn: ['ma-paste-warn', FACTORY_DEFAULTS.pasteWarn],
  };
  const spec = boolKey[key];
  if (!spec || !want.has(key)) return;
  void writeFactoryPatch({ [key]: lsBool(spec[0], spec[1]) });
}
