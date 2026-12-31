/**
 * 「同名不同格式」落库：把 `x.flac` 与 `x.mp3` 收成一部作品的**一个演奏版本 + 若干音质文件**。
 *
 * 模型（别搞成三层）：`track` → 顶层 `recording`（演奏版本，`parent_id IS NULL`）→
 * 它的音质文件（`parent_id` 指向那个版本）。列表树、播放、删除的推导都只认这一层，
 * 所以合并**不是**新建一条顶层版本，而是让**已有的那个版本**占住最好的文件，
 * 其余文件挂在它下面。这样默认版本永远是这个版本，`normalizeOrder` 也不需要改。
 *
 * 这里只做判断与落库，纯规则（怎么算同组、谁更好）在 `shared/audiomerge.js`。
 */
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

import {
  compareQuality,
  mergeKeyOf,
  policyOf,
  qualityOf,
} from '../../shared/audiomerge.js';
import type { Ctx } from './audio';
import { probePatch } from './dropaudio';
import { saveRecording } from './recording';

export type AttachOutcome = 'created' | 'variant' | 'promoted' | 'skipped';

export interface AttachResult {
  outcome: AttachOutcome;
  trackId?: string;
  title?: string;
  /** 跳过/升级的缘由，用来写监控日志 */
  reason?: 'lower' | 'already';
}

interface SiblingRow {
  trackId: string;
  recId: string;
  title: string;
  filePath: string;
  fileHash: string | null;
  durationMs: number | null;
  format: string | null;
  sampleRate: number | null;
  channels: number | null;
  bits: number | null;
  audioPolicy: string | null;
}

function sizeOf(p: string | null | undefined): number {
  if (!p) return 0;
  try {
    return fs.statSync(p).size;
  } catch {
    return 0;
  }
}

function stemOf(p: string): string {
  const base = path.basename(p);
  const i = base.lastIndexOf('.');
  return i > 0 ? base.slice(0, i) : base;
}

/**
 * 找「同一份录音的另一个文件」所在的演奏版本。
 *
 * 用 `LIKE '%stem.%'` 先在 SQL 里粗筛（走一遍 recording 的 file_path，10k 条约 1~3ms，
 * 对一次导入来说可以忽略），再在 JS 里用 `mergeKeyOf` 精确比 —— 为什么不直接在 SQL 里
 * 算「目录 + 去扩展名」：SQLite 没有 basename，硬凑出来的表达式既难读也容易在
 * `C:\` / `\\server\` 上翻车。
 */
export function findSiblingVersion(db: Database.Database, abs: string): SiblingRow | null {
  const stem = stemOf(abs);
  if (!stem) return null;
  const key = mergeKeyOf(abs);
  const esc = stem.replace(/[\\%_]/g, (m) => '\\' + m);
  const rows = db
    .prepare(
      `SELECT r.id AS recId, r.track_id AS trackId, t.title AS title, r.file_path AS filePath,
              r.file_hash AS fileHash, r.duration_ms AS durationMs, r.format AS format,
              r.sample_rate AS sampleRate, r.channels AS channels, r.bits AS bits,
              t.audio_policy AS audioPolicy
         FROM recording r
         JOIN track t ON t.id = r.track_id
        WHERE r.deleted_at IS NULL AND t.deleted_at IS NULL
          AND r.parent_id IS NULL
          AND r.file_path IS NOT NULL AND r.file_path <> ''
          AND lower(r.file_path) LIKE lower(?) ESCAPE '\\'
        ORDER BY r.seq_order, r.seq`
    )
    .all(`%${esc}.%`) as any[];

  for (const r of rows) {
    if (r.filePath && mergeKeyOf(String(r.filePath)) === key) return r as SiblingRow;
  }
  return null;
}

/** 同一路径有没有已经登记过（重扫会反复走到这里） */
function alreadyRegistered(db: Database.Database, trackId: string, abs: string): boolean {
  const hit = db
    .prepare(
      `SELECT 1 FROM recording
        WHERE track_id = ? AND deleted_at IS NULL AND lower(file_path) = lower(?) LIMIT 1`
    )
    .get(trackId, abs);
  return !!hit;
}

/**
 * 把一个新文件接到「同名组」上。
 *
 * @returns `created` = 没有同组的人，调用方按平常的新作品导入；
 *          其它三种都已经处理完毕（落库 + `normalizeOrder` + 写回 JSON 由钩子负责）。
 */
export function attachQualityFile(
  ctx: Ctx,
  abs: string,
  { hash = null, globalPolicy = 'all' }: { hash?: string | null; globalPolicy?: string } = {}
): AttachResult {
  const sib = findSiblingVersion(ctx.db, abs);
  if (!sib) return { outcome: 'created' };
  if (alreadyRegistered(ctx.db, sib.trackId, abs)) {
    return { outcome: 'skipped', trackId: sib.trackId, title: sib.title, reason: 'already' };
  }

  const patch = probePatch(abs, hash);
  const next = qualityOf({ ...patch, fileSize: sizeOf(abs) });
  const cur = qualityOf({
    format: sib.format,
    bits: sib.bits ?? 0,
    sampleRate: sib.sampleRate ?? 0,
    channels: sib.channels ?? 0,
    durationMs: sib.durationMs ?? 0,
    fileSize: sizeOf(sib.filePath),
  });
  const policy = policyOf(sib.audioPolicy, globalPolicy);
  const better = compareQuality(next, cur) > 0;

  if (!better) {
    /**
     * `highest` = 只登记最高音质：这一份不登记，文件原样留在磁盘上。
     *
     * 为什么不是「删掉它」：监控的职责是「你放什么我登记什么」，删用户的文件超出了
     * 这个职责（重复文件那条路径也是**问过用户**才删的）。
     *
     * 自愈是免费的：如果哪天高音质那份被删了，下一轮扫描这个低音质就成了唯一，
     * `findSiblingVersion` 找不到同组，它会按新作品正常登记。
     */
    if (policy === 'highest') {
      return { outcome: 'skipped', trackId: sib.trackId, title: sib.title, reason: 'lower' };
    }
    saveRecording(ctx, { trackId: sib.trackId, parentId: sib.recId, ...patch });
    return { outcome: 'variant', trackId: sib.trackId, title: sib.title };
  }

  // 新文件更好：把版本自己的文件换过去（默认版本 = 顺序第一且有效的那个，不用动）
  if (policy === 'all' && sib.filePath) {
    const demoted = ctx.db
      .prepare(
        `SELECT 1 FROM recording
          WHERE parent_id = ? AND deleted_at IS NULL AND lower(file_path) = lower(?) LIMIT 1`
      )
      .get(sib.recId, sib.filePath);
    if (!demoted) {
      // 旧的主文件降成「同版音质」，不然它就从库里消失了（`highest` 下才允许它消失）
      saveRecording(ctx, {
        trackId: sib.trackId,
        parentId: sib.recId,
        filePath: sib.filePath,
        fileHash: sib.fileHash ?? null,
        durationMs: sib.durationMs ?? 0,
        format: sib.format ?? null,
        sampleRate: sib.sampleRate ?? 0,
        channels: sib.channels ?? 0,
        bits: sib.bits ?? 0,
      });
    }
  }
  saveRecording(ctx, { trackId: sib.trackId, id: sib.recId, ...patch });
  return { outcome: 'promoted', trackId: sib.trackId, title: sib.title };
}

/* ------------------------------------------------------------------ */
/* 存量：已经作为两条独立作品进库的同名组                              */
/* ------------------------------------------------------------------ */

export interface PendingPair {
  /** 合并键，用作界面上的稳定标识 */
  key: string;
  /** 保留的那条（音质最好的） */
  keep: { id: string; title: string; format: string | null; filePath: string };
  /** 会被并进去的那条 */
  drop: { id: string; title: string; format: string | null; filePath: string };
  dir: string;
}

/** 只比顶层录音（合并的前提就是「一份录音的两个编码」） */
interface TrackFileRow {
  id: string;
  title: string;
  filePath: string;
  format: string | null;
  durationMs: number | null;
  bits: number | null;
  sampleRate: number | null;
  channels: number | null;
}

/**
 * 每部作品**一行**：取它的默认顶层版本（没有默认就取顺序第一的那条）。
 *
 * 不能直接 `LEFT JOIN recording` 了事 —— 一部作品有 N 个演奏版本就会产生 N 行，
 * 同名组里就会冒出「自己配自己」的假配对（实测：226 首里 34 组，其中十几组
 * keep 和 drop 是同一首）。
 */
function trackFiles(db: Database.Database): TrackFileRow[] {
  return db
    .prepare(
      `SELECT t.id AS id, t.title AS title, t.file_path AS filePath, r.format AS format,
              r.duration_ms AS durationMs, r.bits AS bits, r.sample_rate AS sampleRate,
              r.channels AS channels
         FROM track t
         LEFT JOIN recording r ON r.id = (
                SELECT x.id FROM recording x
                 WHERE x.track_id = t.id AND x.deleted_at IS NULL AND x.parent_id IS NULL
                 ORDER BY (x.is_default = 1) DESC, x.seq_order, x.seq
                 LIMIT 1)
        WHERE t.deleted_at IS NULL AND t.parent_id IS NULL
          AND t.file_path IS NOT NULL AND t.file_path <> ''`
    )
    .all() as any[];
}

/**
 * 库里「同目录同名」却仍然是两条独立作品的组。
 *
 * 只列**至少能读到两份文件**的组（文件不在的没法比较音质，合并了也只是把死链搬个地方）。
 */
export function pendingPairs(db: Database.Database): PendingPair[] {
  const rows = trackFiles(db);
  const groups = new Map<string, TrackFileRow[]>();
  for (const r of rows) {
    const k = mergeKeyOf(r.filePath);
    if (!k) continue;
    const list = groups.get(k) ?? [];
    list.push(r);
    groups.set(k, list);
  }

  const out: PendingPair[] = [];
  for (const [key, list] of groups) {
    if (list.length < 2) continue;
    const alive = list.filter((r) => fs.existsSync(r.filePath));
    if (alive.length < 2) continue;
    // 最好的那份留下；其余按音质从高到低（先并最好的，剩下的下一轮再并）
    const sorted = [...alive].sort((a, b) => {
      const qa = qualityOf({ ...a, fileSize: sizeOf(a.filePath) });
      const qb = qualityOf({ ...b, fileSize: sizeOf(b.filePath) });
      return compareQuality(qb, qa);
    });
    for (let i = 1; i < sorted.length; i++) {
      // 同一部作品被登记了两次（路径完全相同）也算一组：那是重复登记，不是两个音质
      if (sorted[i].id === sorted[0].id) continue;
      out.push({
        key: `${key}#${sorted[i].id}`,
        keep: { id: sorted[0].id, title: sorted[0].title, format: sorted[0].format, filePath: sorted[0].filePath },
        drop: { id: sorted[i].id, title: sorted[i].title, format: sorted[i].format, filePath: sorted[i].filePath },
        dir: path.dirname(sorted[0].filePath),
      });
    }
  }
  return out;
}

/**
 * 把 `drop` 那条作品并进 `keep`：它的录音变成 keep 默认版本下的**音质文件**，然后软删空作品。
 *
 * 安全边界：只合「两个都有文件、同目录同名」的；调用方（界面）必须先给用户看过预览。
 * 被并掉的作品如果带着分析事件 / 标签，**整组跳过** —— 那些数据没有地方安放，
 * 悄悄丢掉比不合更糟。
 */
export function mergePair(
  ctx: Ctx,
  keepTrackId: string,
  dropTrackId: string
): { ok: boolean; reason?: 'same' | 'missing' | 'hasData' | 'noTarget' | 'notPair' } {
  if (!keepTrackId || !dropTrackId || keepTrackId === dropTrackId) return { ok: false, reason: 'same' };
  const db = ctx.db;

  const keep = db.prepare(`SELECT * FROM track WHERE id = ? AND deleted_at IS NULL`).get(keepTrackId) as any;
  const drop = db.prepare(`SELECT * FROM track WHERE id = ? AND deleted_at IS NULL`).get(dropTrackId) as any;
  if (!keep || !drop) return { ok: false, reason: 'missing' };
  if (!keep.file_path || !drop.file_path) return { ok: false, reason: 'missing' };
  if (mergeKeyOf(keep.file_path) !== mergeKeyOf(drop.file_path)) return { ok: false, reason: 'notPair' };

  const hasData =
    (
      db
        .prepare(
          `SELECT 1 FROM analysis a
            WHERE a.track_id = ? AND a.deleted_at IS NULL
              AND (EXISTS (SELECT 1 FROM analysis_event e WHERE e.analysis_id = a.id)
                OR EXISTS (SELECT 1 FROM analysis_marker m WHERE m.analysis_id = a.id))
            LIMIT 1`
        )
        .get(dropTrackId) as any
    ) ||
    (db.prepare(`SELECT 1 FROM track_tag WHERE track_id = ? LIMIT 1`).get(dropTrackId) as any);
  if (hasData) return { ok: false, reason: 'hasData' };

  const target = db
    .prepare(
      `SELECT * FROM recording WHERE track_id = ? AND deleted_at IS NULL AND parent_id IS NULL
        ORDER BY seq_order, seq LIMIT 1`
    )
    .get(keepTrackId) as any;
  if (!target) return { ok: false, reason: 'noTarget' };

  db.transaction(() => {
    const sources = db
      .prepare(`SELECT * FROM recording WHERE track_id = ? AND deleted_at IS NULL ORDER BY seq_order, seq`)
      .all(dropTrackId) as any[];
    for (const r of sources) {
      // 同一路径已经挂在 keep 下面就不重复插
      const dup = db
        .prepare(`SELECT 1 FROM recording WHERE track_id = ? AND deleted_at IS NULL AND lower(file_path) = lower(?) LIMIT 1`)
        .get(keepTrackId, r.file_path ?? '');
      if (dup) continue;
      saveRecording(ctx, {
        trackId: keepTrackId,
        parentId: target.id,
        filePath: r.file_path ?? '',
        fileHash: r.file_hash ?? null,
        durationMs: r.duration_ms ?? 0,
        format: r.format ?? null,
        sampleRate: r.sample_rate ?? 0,
        channels: r.channels ?? 0,
        bits: r.bits ?? 0,
      });
    }
    const now = Date.now();
    // 被并掉的作品留一条软删记录（可查、可恢复），物理删太狠了
    db.prepare(`UPDATE recording SET deleted_at = ?, updated_at = ? WHERE track_id = ? AND deleted_at IS NULL`)
      .run(now, now, dropTrackId);
    db.prepare(`UPDATE analysis SET deleted_at = ? WHERE track_id = ? AND deleted_at IS NULL`)
      .run(now, dropTrackId);
    db.prepare(`UPDATE track SET deleted_at = ?, updated_at = ? WHERE id = ?`).run(now, now, dropTrackId);
  })();
  return { ok: true };
}
