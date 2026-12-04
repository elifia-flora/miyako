import { FACTORY_DEFAULTS } from '@shared/factory-defaults.js';

/** 曲目列表的字段顺序和显隐。播放来源那一窄列不在这里，它一直在最左边。 */
export const LIB_FIELDS = [
  { id: 'title', width: 'minmax(160px, 1fr)' },
  { id: 'progress', width: '84px' },
  { id: 'meter', width: '52px' },
  { id: 'bpm', width: '54px' },
  { id: 'period', width: '72px' },
  { id: 'genre', width: '72px' },
  { id: 'key', width: 'minmax(88px, 160px)' },
] as const;

export type LibFieldId = (typeof LIB_FIELDS)[number]['id'];
export type LibCol = { id: LibFieldId; on: boolean };

const KEY = 'ma-library-cols';
const WIDTH = Object.fromEntries(LIB_FIELDS.map((f) => [f.id, f.width])) as Record<LibFieldId, string>;

function normalizeCols(raw: unknown): LibCol[] | null {
  if (!Array.isArray(raw)) return null;
  const known = new Set(LIB_FIELDS.map((f) => f.id));
  const out: LibCol[] = [];
  const seen = new Set<LibFieldId>();
  for (const item of raw) {
    const id = (item as { id?: LibFieldId })?.id;
    if (!id || !known.has(id) || seen.has(id)) continue;
    seen.add(id);
    out.push({ id, on: (item as { on?: boolean }).on !== false });
  }
  if (!out.length) return null;
  for (const f of LIB_FIELDS) if (!seen.has(f.id)) out.push({ id: f.id, on: true });
  if (!out.some((c) => c.on)) out.forEach((c) => { if (c.id === 'title') c.on = true; });
  return out;
}

export function defaultLibCols(): LibCol[] {
  return normalizeCols((FACTORY_DEFAULTS as { libraryCols?: unknown }).libraryCols)
    ?? LIB_FIELDS.map((f) => ({ id: f.id, on: true }));
}

export function readLibCols(): LibCol[] {
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    return normalizeCols(raw) ?? defaultLibCols();
  } catch {
    return defaultLibCols();
  }
}

export function writeLibCols(cols: LibCol[]): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(cols));
  } catch {
    /* 会话内仍然生效 */
  }
}

export function libGridTemplate(cols: LibCol[]): string {
  const parts = ['18px'];
  for (const c of cols) if (c.on) parts.push(WIDTH[c.id]);
  if (parts.length === 1) parts.push(WIDTH.title);
  return parts.join(' ');
}
