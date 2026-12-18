/**
 * 从 JSON 的 `recordings` 重建录音层（schema v4）。
 *
 * 背景：录音层以前只活在 SQLite 里，JSON 仅带一条 `timeline.audioPath`。于是
 * 「JSON 是源、SQLite 是可重建缓存」这条规矩对录音层不成立 —— 删库就只剩一条。
 * 现在 JSON 里每个版本都有 `id` / 顺序 / 默认标记 / 元信息 / `file` 引用，这里负责：
 *
 * 1. **空库重建**（`restoreRecordingsFromJson`）：库里一条录音都没有时，按 JSON 原样
 *    插回来（含 id、`seqOrder`、`isDefault`、`parentId` 变体关系）。只在「没有」时动手，
 *    所以平时启动是一次 `COUNT(*)`；也不会覆盖用户在界面里新加的版本。
 * 2. **路径刷新**（`refreshRecordingPaths`）：库里已经有版本时，按 id 对上 JSON，
 *    把 `file` 引用在当前机器上解析出的、**确实存在**的路径写回 `recording.file_path`。
 *    这是「换机器后重设媒体路径根 → 所有版本一起复活」的实现点。
 *
 * 两件事都**不猜**：解析不到就保持原样（列表里那一条会显示文件缺失），
 * 不会凭文件名去别处找一份同名音频顶上来。
 */
import fs from 'node:fs';
import type Database from 'better-sqlite3';
import { newId } from '../db/ids';
import { isFileRef, resolveFileRef } from '../../shared/recording-ref.js';
import type { LibraryRoot } from '../../shared/types';

export interface RestoreCtx {
  db: Database.Database;
  dataDir: string;
  roots: LibraryRoot[];
}

const FOLD = process.platform === 'win32';

/** 与库列一一对应的插入语句；`seq` 自增，不写 */
const INSERT_COLS = [
  'id',
  'track_id',
  'parent_id',
  'performers',
  'orchestra',
  'conductor',
  'soloist',
  'credits_json',
  'recording_place',
  'recorded_year',
  'mix_engineer',
  'mastering_engineer',
  'label',
  'catalog_no',
  'release_year',
  'file_path',
  'duration_ms',
  'format',
  'sample_rate',
  'channels',
  'bits',
  'is_default',
  'note',
  'seq_order',
  'added_at',
  'updated_at',
  'deleted_at',
  'link',
  'audio_offset_ms',
  'file_hash',
  'lyrics_rel',
  'cover_rel',
] as const;

function str(v: unknown): string | null {
  return typeof v === 'string' && v ? v : null;
}

function num(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) && n !== 0 ? n : null;
}

/** JSON 的 `file` → 当前机器上的绝对路径（解析不到给 null，不抛） */
function pathOf(ref: unknown, ctx: RestoreCtx): string | null {
  if (!isFileRef(ref)) return null;
  const r = resolveFileRef(ref, { dataDir: ctx.dataDir, roots: ctx.roots, foldCase: FOLD });
  return r.path;
}

/**
 * 库里没有任何有效录音时，用 JSON 的清单整份重建。
 *
 * @returns 实际插入的条数（0 = 库里有版本，什么都没做）
 */
export function restoreRecordingsFromJson(
  ctx: RestoreCtx,
  trackId: string,
  list: unknown,
  legacyAudioPath?: string | null
): number {
  const items = Array.isArray(list) ? list.filter((r) => r && typeof r === 'object') : [];
  if (!items.length) return 0;

  const existing = (
    ctx.db
      .prepare(`SELECT COUNT(*) AS c FROM recording WHERE track_id = ? AND deleted_at IS NULL`)
      .get(trackId) as any
  ).c as number;
  if (existing > 0) return 0;

  /**
   * 变体（`parentId` 非空）必须排在父后面：外键开着，先插子会失败。
   * 顺序里再按 JSON 的 `seqOrder` 稳定一次，保证重建后的「播放优先级」与原样一致。
   */
  const sorted = [...items].sort((a: any, b: any) => {
    const pa = a.parentId ? 1 : 0;
    const pb = b.parentId ? 1 : 0;
    if (pa !== pb) return pa - pb;
    return (Number(a.seqOrder) || 0) - (Number(b.seqOrder) || 0);
  });

  const now = Date.now();
  const ins = ctx.db.prepare(
    `INSERT INTO recording (${INSERT_COLS.join(',')}) VALUES (${INSERT_COLS.map(() => '?').join(',')})`
  );

  /** JSON 里的 id 优先（跨机器稳定）；老档案没 id 就发一个，下一次写回会带上 */
  const idOf = (r: any): string => (typeof r.id === 'string' && r.id ? r.id : newId('rec', now));

  let defaultAssigned = false;
  const defaultPaths: string[] = [];
  let inserted = 0;

  ctx.db.transaction(() => {
    for (const r of sorted) {
      const id = idOf(r);
      const file = pathOf((r as any).file, ctx)
        // 老档案没有 recordings：只有一条 `timeline.audioPath`，给默认那一条用
        ?? (defaultAssigned || (r as any).file ? null : legacyAudioPath ?? null);
      const media = ((r as any).media ?? {}) as any;
      // 默认标记只认一条：JSON 里若有多条 true（手改过），只有第一条算
      const isDefault = (r as any).isDefault === true && !defaultAssigned;
      if (isDefault) {
        defaultAssigned = true;
        if (file) defaultPaths.push(file);
      }
      ins.run(
        id,
        trackId,
        str((r as any).parentId),
        JSON.stringify(Array.isArray((r as any).performers) ? (r as any).performers : []),
        str((r as any).orchestra) ?? '',
        str((r as any).conductor) ?? '',
        str((r as any).soloist) ?? '',
        JSON.stringify((r as any).credits ?? {}),
        str((r as any).recordingPlace) ?? '',
        num((r as any).recordedYear),
        str((r as any).mixEngineer) ?? '',
        str((r as any).masteringEngineer) ?? '',
        str((r as any).label) ?? '',
        str((r as any).catalogNo) ?? '',
        num((r as any).releaseYear),
        file,
        num(media.durationMs),
        str(media.format),
        num(media.sampleRate),
        num(media.channels),
        num(media.bits),
        isDefault ? 1 : 0,
        str((r as any).note) ?? '',
        Number((r as any).seqOrder) || 0,
        now,
        now,
        null,
        str((r as any).link) ?? '',
        Number((r as any).audioOffsetMs) || 0,
        str((r as any).fileHash),
        str((r as any).lyrics),
        str((r as any).cover)
      );
      inserted += 1;
    }

    /**
     * 一条 `isDefault` 都没有（老档案 / 手改漏了）：把顺序第一条提成默认，
     * 否则双击作品时 `defaultRecording()` 找不到「点作品播哪一版」。
     */
    if (!defaultAssigned) {
      ctx.db
        .prepare(
          `UPDATE recording SET is_default = 1
            WHERE id = (SELECT id FROM recording WHERE track_id = ? AND deleted_at IS NULL
                         ORDER BY seq_order, seq LIMIT 1)`
        )
        .run(trackId);
    }

    /** 作品层的 `file_path` 跟着默认版本走：列表双击播的就是它 */
    const first = ctx.db
      .prepare(
        `SELECT file_path FROM recording WHERE track_id = ? AND deleted_at IS NULL
          ORDER BY (is_default = 1) DESC, seq_order, seq LIMIT 1`
      )
      .get(trackId) as any;
    if (first?.file_path) {
      ctx.db.prepare(`UPDATE track SET file_path = ? WHERE id = ?`).run(first.file_path, trackId);
    }
  })();

  return inserted;
}

/**
 * 库里已有版本时，把 JSON 引用解析出的**存在**路径写回。
 *
 * 只在「解析出的路径存在、且与库里不同」时更新：换机器后用户重设媒体路径根，
 * 这一步就会把所有相对引用一次性接到新位置；文件没了的保持原样，交给界面报缺失。
 */
export function refreshRecordingPaths(ctx: RestoreCtx, trackId: string, list: unknown): number {
  const items = Array.isArray(list) ? list : [];
  if (!items.length) return 0;
  const byId = new Map<string, any>();
  for (const r of items) {
    if (r && typeof r === 'object' && typeof (r as any).id === 'string') byId.set((r as any).id, r);
  }
  if (!byId.size) return 0;

  const rows = ctx.db
    .prepare(`SELECT id, file_path FROM recording WHERE track_id = ? AND deleted_at IS NULL`)
    .all(trackId) as any[];

  let updated = 0;
  const up = ctx.db.prepare(`UPDATE recording SET file_path = ?, updated_at = ? WHERE id = ?`);
  const now = Date.now();
  for (const row of rows) {
    const item = byId.get(row.id);
    if (!item) continue;
    const next = pathOf(item.file, ctx);
    if (!next || next === row.file_path) continue;
    if (!fs.existsSync(next)) continue;
    up.run(next, now, row.id);
    updated += 1;
  }
  return updated;
}
