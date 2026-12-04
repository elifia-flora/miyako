/**
 * 完成度：只自动从「未整理」走到「进行中」。
 * 用户改成待完善、已完成或自己写的标记之后，不再被后续编辑盖掉。
 */
import type Database from 'better-sqlite3';

function readExtra(raw: string | null): Record<string, unknown> {
  if (!raw) return {};
  try {
    const v = JSON.parse(raw);
    return v && typeof v === 'object' ? v : {};
  } catch {
    return {};
  }
}

export function bumpProgressIfRaw(db: Database.Database, trackId: string | null | undefined): void {
  if (!trackId) return;
  const row = db.prepare(`SELECT extra FROM track WHERE id = ? AND deleted_at IS NULL`).get(trackId) as
    | { extra: string | null }
    | undefined;
  if (!row) return;
  const extra = readExtra(row.extra);
  if (extra.progress !== 'raw') return;
  extra.progress = 'wip';
  db.prepare(`UPDATE track SET extra = ?, updated_at = ? WHERE id = ?`).run(
    JSON.stringify(extra),
    Date.now(),
    trackId
  );
}

export function bumpProgressByAnalysis(db: Database.Database, analysisId: string | null | undefined): void {
  if (!analysisId) return;
  const row = db.prepare(`SELECT track_id FROM analysis WHERE id = ?`).get(analysisId) as
    | { track_id: string }
    | undefined;
  if (row?.track_id) bumpProgressIfRaw(db, row.track_id);
}
