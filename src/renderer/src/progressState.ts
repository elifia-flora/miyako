import { ref } from 'vue';
import { FACTORY_DEFAULTS } from '@shared/factory-defaults.js';

/** 内置标记的 id 不随界面语言变。用户自己写的词原样当 id。 */
export const PROGRESS_BUILTINS = [
  { id: 'raw', token: 'danger', key: 'progress.raw' },
  { id: 'wip', token: 'warn', key: 'progress.wip' },
  { id: 'polish', token: 'info', key: 'progress.polish' },
  { id: 'done', token: 'accent', key: 'progress.done' },
] as const;

export type ProgressId = (typeof PROGRESS_BUILTINS)[number]['id'];

const COLOR_KEY = 'ma-progress-colors';
const TAG_KEY = 'ma-progress-tags';

/** 任一界面语言下打出这些词，都认成内置标记，而不是再造一个同义词。 */
const ALIAS: Record<ProgressId, string[]> = {
  raw: ['raw', '未整理', 'unsorted'],
  wip: ['wip', '进行中', '進行中', '作業中', 'in progress'],
  polish: ['polish', '待完善', '要補完', '仕上げ待ち', 'to finish', 'needs work'],
  done: ['done', '已完成', '完了'],
};

export type ProgressColors = Record<ProgressId, string>;
export type ProgressTag = { name: string; color: string };

function emptyColors(): ProgressColors {
  return { raw: '', wip: '', polish: '', done: '' };
}

function hexOf(v: unknown): string {
  return typeof v === 'string' && /^#[0-9a-fA-F]{6}$/.test(v) ? v : '';
}

export function readProgressColors(): ProgressColors {
  const out = emptyColors();
  const fac = (FACTORY_DEFAULTS as { progressColor?: Partial<ProgressColors> }).progressColor ?? {};
  for (const b of PROGRESS_BUILTINS) out[b.id] = hexOf(fac[b.id]);
  try {
    const raw = JSON.parse(localStorage.getItem(COLOR_KEY) || 'null');
    if (raw && typeof raw === 'object') {
      for (const b of PROGRESS_BUILTINS) {
        if (raw[b.id] === '') out[b.id] = '';
        else if (hexOf(raw[b.id])) out[b.id] = hexOf(raw[b.id]);
      }
    }
  } catch {
    /* 用默认 */
  }
  return out;
}

export function readProgressTags(): ProgressTag[] {
  try {
    const raw = JSON.parse(localStorage.getItem(TAG_KEY) || '[]');
    if (!Array.isArray(raw)) return [];
    const out: ProgressTag[] = [];
    const seen = new Set<string>();
    for (const item of raw) {
      const name = String(item?.name ?? '').trim();
      if (!name || seen.has(name) || builtinOf(name)) continue;
      seen.add(name);
      out.push({ name, color: hexOf(item?.color) });
    }
    return out;
  } catch {
    return [];
  }
}

export const progressColors = ref<ProgressColors>(readProgressColors());
export const progressTags = ref<ProgressTag[]>(readProgressTags());

function saveColors() {
  try {
    localStorage.setItem(COLOR_KEY, JSON.stringify(progressColors.value));
  } catch {
    /* 会话内仍然生效 */
  }
}

function saveTags() {
  try {
    localStorage.setItem(TAG_KEY, JSON.stringify(progressTags.value));
  } catch {
    /* 会话内仍然生效 */
  }
}

export function builtinOf(value: string | null | undefined): ProgressId | null {
  const s = String(value ?? '').trim().toLowerCase();
  if (!s) return null;
  for (const id of Object.keys(ALIAS) as ProgressId[]) {
    if (ALIAS[id].some((a) => a.toLowerCase() === s)) return id;
  }
  return null;
}

export function resolveProgress(input: string): string | null {
  const s = input.trim();
  if (!s) return null;
  return builtinOf(s) ?? s;
}

export function progressLabel(value: string | null | undefined, translate: (key: string) => string): string {
  if (!value) return '';
  const id = builtinOf(value);
  if (id) return translate(PROGRESS_BUILTINS.find((b) => b.id === id)!.key);
  return value;
}

export function progressColor(value: string | null | undefined): string {
  if (!value) return 'inherit';
  const id = builtinOf(value);
  if (id) {
    const over = progressColors.value[id];
    if (over) return over;
    const token = PROGRESS_BUILTINS.find((b) => b.id === id)!.token;
    return `var(--${token})`;
  }
  const tag = progressTags.value.find((t) => t.name === value);
  return tag?.color || 'var(--text)';
}

export function tokenHex(token: string): string {
  const v = getComputedStyle(document.documentElement).getPropertyValue(`--${token}`).trim();
  return hexOf(v) || '#888888';
}

export function setProgressColor(id: string, hex: string) {
  const next = hexOf(hex);
  if (!next) return;
  const builtin = builtinOf(id);
  if (builtin) {
    progressColors.value = { ...progressColors.value, [builtin]: next };
    saveColors();
    return;
  }
  progressTags.value = progressTags.value.map((t) => (t.name === id ? { ...t, color: next } : t));
  saveTags();
}

export function resetProgressColor(id: string) {
  const builtin = builtinOf(id);
  if (builtin) {
    progressColors.value = { ...progressColors.value, [builtin]: '' };
    saveColors();
    return;
  }
  progressTags.value = progressTags.value.map((t) => (t.name === id ? { ...t, color: '' } : t));
  saveTags();
}

export function rememberProgressTag(name: string) {
  const s = name.trim();
  if (!s || builtinOf(s)) return;
  if (progressTags.value.some((t) => t.name === s)) return;
  progressTags.value = [...progressTags.value, { name: s, color: '' }];
  saveTags();
}

export function removeProgressTag(name: string) {
  progressTags.value = progressTags.value.filter((t) => t.name !== name);
  saveTags();
}

export function progressSuggestions(query: string, translate: (key: string) => string) {
  const q = query.trim().toLowerCase();
  const items = [
    ...PROGRESS_BUILTINS.map((b) => ({ value: b.id, label: translate(b.key) })),
    ...progressTags.value.map((t) => ({ value: t.name, label: t.name })),
  ];
  if (!q) return items;
  return items.filter((it) => it.label.toLowerCase().includes(q) || it.value.toLowerCase().includes(q));
}
