import { FACTORY_DEFAULTS } from '@shared/factory-defaults.js';

/** 各自一套字号的面板。时间线只放大画布上的字，避免把波形位图一起放大发糊。 */
export const PANEL_IDS = ['side', 'library', 'detail', 'grid', 'transport', 'status'] as const;
export type PanelId = (typeof PANEL_IDS)[number];

const KEY = 'ma-panel-font';

export type PanelFont = Record<PanelId, number>;

function clamp(n: number): number {
  if (!Number.isFinite(n)) return 1;
  return Math.min(1.8, Math.max(0.8, Math.round(n * 100) / 100));
}

export function defaultPanelFont(): PanelFont {
  const src = (FACTORY_DEFAULTS as { panelFont?: Partial<PanelFont> }).panelFont ?? {};
  const out = {} as PanelFont;
  for (const id of PANEL_IDS) out[id] = clamp(Number(src[id] ?? 1));
  return out;
}

export function readPanelFont(): PanelFont {
  const out = defaultPanelFont();
  try {
    const raw = JSON.parse(localStorage.getItem(KEY) || 'null');
    if (!raw || typeof raw !== 'object') return out;
    for (const id of PANEL_IDS) {
      if (raw[id] != null) out[id] = clamp(Number(raw[id]));
    }
  } catch {
    /* 坏数据用默认 */
  }
  return out;
}

export function writePanelFont(font: PanelFont): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(font));
  } catch {
    /* 隐私模式：这次会话里的样式仍然在 */
  }
}

export function applyPanelVars(font: PanelFont): void {
  const root = document.documentElement;
  for (const id of PANEL_IDS) root.style.setProperty(`--pf-${id}`, String(font[id]));
}
