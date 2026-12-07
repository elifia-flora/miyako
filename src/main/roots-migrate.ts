/**
 * 一次性迁移的 IO 编排：库 → 计划 → 写配置 → 重写 JSON → 落地标记。
 *
 * 判断全在 `shared/roots.js`（纯函数、可单测），这里只负责读库、写文件、调 `syncTrackJson`。
 *
 * 为什么只跑一次（标记文件）：
 *   跑完之后，新产生的引用都会经过「手动绑定 / 监控目录 / 拖放导入」三条自动建根路径，
 *   不会再留下 `abs`。所以这次只需要处理“升级前就存在”的存量。
 *   标记存在时连库都不查 —— 1 万首的启动不该为一次已经做完的事付查询成本。
 */
import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';

import { foldsCase, mergePaths, planRootsMigration, rootCoveringDir } from '../shared/roots.js';
import type { LibraryRoot } from '../shared/types';

export interface RootsMigrationDeps {
  db: Database.Database;
  dataDir: string;
  /** 当前根清单（调用前已经从配置读好） */
  roots: LibraryRoot[];
  /** 写回根清单。抛错 = 放弃本次迁移（标记不写，下次重跑） */
  saveRoots: (next: LibraryRoot[]) => void;
  /** 重写某件作品的 JSON。传 null 是安全的（内部会忽略） */
  syncTrackJson: (trackId: string | null) => void;
  platform?: string;
}

export interface RootsMigrationResult {
  /** 新增的根数 */
  addedRoots: number;
  /** 新增根的路径（日志用） */
  rootPaths: string[];
  /** 重写了多少件作品的 JSON */
  resynced: number;
  /** 因为到上限而放弃的目录数 */
  skippedByLimit: number;
}

/**
 * 跑一次。返回 `null` = 之前已经跑过（标记存在），什么都没做。
 */
export function runRootsMigration(deps: RootsMigrationDeps): RootsMigrationResult | null {
  const marker = path.join(deps.dataDir, '.roots-migrated');
  try {
    if (fs.existsSync(marker)) return null;
  } catch {
    // 读不到标记就当成没跑过：多跑一次是幂等的，漏跑会让用户的路径永远不可迁移
  }

  const foldCase = foldsCase(deps.platform ?? process.platform);
  const exists = (p: string) => {
    try {
      return fs.existsSync(p);
    } catch {
      return false;
    }
  };

  const trackRows = deps.db
    .prepare(`SELECT id, file_path AS p FROM track WHERE deleted_at IS NULL AND IFNULL(file_path,'') <> ''`)
    .all() as { id: string; p: string }[];
  const recRows = deps.db
    .prepare(
      `SELECT DISTINCT track_id AS id, file_path AS p FROM recording
        WHERE deleted_at IS NULL AND IFNULL(file_path,'') <> ''`
    )
    .all() as { id: string; p: string }[];

  const paths = mergePaths(
    trackRows.map((r) => r.p),
    recRows.map((r) => r.p)
  );

  const plan = planRootsMigration(paths, {
    dataDir: deps.dataDir,
    roots: deps.roots,
    foldCase,
    exists,
  });

  const allRoots = [...deps.roots, ...(plan.roots as LibraryRoot[])];

  // 先落配置：JSON 里的 `file` 引用要靠这些根才能算出来
  if (plan.roots.length) deps.saveRoots(allRoots);

  /**
   * 重写「能落进任何一个根」的作品，**不只是新根**。
   *
   * 为什么（2026-12-08 实测踩到）：配置里可能早就有根了（自动建根是逐次加的），
   * 但 JSON 是在根加之前写的 —— 于是库里的路径能算出相对引用，档案里却还是 `abs`。
   * 只看新根会漏掉这整批“配置领先、JSON 落后”的存量（当时真实数据：7 个根，
   * 195 条 abs 里大部分其实早就能落进去）。
   *
   * 代价是已正确的档案会被重写一次。一次性、幂等、且标记写在最后，
   * 比“漏掉一半引用”划算得多。
   */
  let resynced = 0;
  const hit = new Set<string>();
  for (const r of [...trackRows, ...recRows] as { id: string; p: string }[]) {
    if (rootCoveringDir(r.p, allRoots, foldCase)) hit.add(r.id);
  }
  for (const id of hit) {
    try {
      deps.syncTrackJson(id);
      resynced += 1;
    } catch (err) {
      // 单份写失败不该中断整批：下次启动还会补（标记在最后才写）
      console.warn('[roots] 重写档案失败：', id, err);
    }
  }

  try {
    fs.writeFileSync(
      marker,
      JSON.stringify(
        { at: Date.now(), addedRoots: plan.roots.length, resynced },
        null,
        0
      ) + '\n',
      'utf8'
    );
  } catch (err) {
    // 写不了标记就下次再跑一遍：幂等，最差多几次 sync
    console.warn('[roots] 迁移标记写不进去：', err);
  }

  return {
    addedRoots: plan.roots.length,
    rootPaths: (plan.roots as LibraryRoot[]).map((r) => r.path),
    resynced,
    skippedByLimit: plan.skippedByLimit,
  };
}
