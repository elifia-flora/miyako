/**
 * 媒体路径根的判据（纯函数）。
 *
 * 为什么在 shared 而不是 main：这里全是“算”，没有一个 fs / config 调用，
 * 而三处消费者（手动绑定、监控目录、一次性迁移）必须用完全同一套规则 ——
 * 规则写两遍，迟早出现“重复根”或“父根已覆盖又加子根”（同一批文件两个相对基准，
 * 重建时谁赢看遍历顺序）。
 *
 * 放在 shared 还顺便让它能被 `node --test` 直接加载（main 下的 .ts 不行）。
 */

import { monitorPathKey } from './monitor.js';
import { fileRefOf } from './recording-ref.js';

/** 自动建根的上限。到顶就保持 `abs`（仅本机）并记日志，而不是无限长 */
export const MAX_AUTO_ROOTS = 100;

/** Windows 上路径判重要折大小写；其余平台不折（见 monitor.js 的说明） */
export function foldsCase(platform) {
  return platform === 'win32';
}

/**
 * 路径 → 稳定的短 id（FNV-1a 32 位）。
 *
 * 只用来当 JSON 里 `{ kind: 'root', root: 'r-xxxx' }` 的锚点，不做安全用途。
 * 稳定很重要：同一条路径在任何一次会话里都要得到同一个 id，
 * 否则每启动一次就把所有 JSON 的相对引用重写一遍。
 */
export function rootIdFor(dir) {
  let h = 2166136261;
  const text = monitorPathKey(dir).toLowerCase();
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  return `r-${(h >>> 0).toString(36)}`;
}

/**
 * 取父目录。不 import `node:path`：shared 要保持可在浏览器侧加载，
 * 而且 `path.dirname` 在不同平台上对另一种分隔符的处理不一致。
 */
export function dirOf(p) {
  const s = String(p ?? '');
  if (!s) return '';
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  if (i <= 0) return '';
  const head = s.slice(0, i);
  // `C:/Music` 的父是 `C:/`，不是 `C:` —— 少一个斜杠会让“盘符根”判定失效
  if (/^[a-zA-Z]:$/.test(head)) return head + '/';
  return head;
}

/** 目录名：两种分隔符都认 */
function baseName(p) {
  return String(p ?? '').split(/[\\/]/).filter(Boolean).pop() || String(p ?? '');
}

/**
 * 盘符根（`C:\`、`C:`）与 UNC 共享根（`\\server\share`）。
 *
 * 它们不能当媒体路径根：在 `C:\` 下算相对路径会得到 `Users/Administrator/Music/a.flac`，
 * 换机器重指 `C:\` 等于重指整个盘，可迁移性名存实亡。
 */
export function isFilesystemRoot(p) {
  const s = String(p ?? '').trim();
  if (!s) return false;
  if (/^[a-zA-Z]:[\\/]?$/.test(s)) return true;
  return /^\\\\[^\\/]+[\\/][^\\/]+[\\/]?$/.test(s);
}

/**
 * 这个目录被哪个根覆盖（含“目录本身就是根”）。
 *
 * 不能用 `fileRefOf` 代替：它对“路径正好等于根”会返回 `abs`（相对路径为空），
 * 而监控目录恰恰经常就是根本身。
 */
export function rootCoveringDir(dir, roots, foldCase = false) {
  const key = monitorPathKey(dir, { foldCase });
  if (!key) return null;
  let best = null;
  let bestLen = -1;
  for (const r of Array.isArray(roots) ? roots : []) {
    const rk = monitorPathKey(r?.path, { foldCase });
    if (!rk) continue;
    if (key !== rk && !key.startsWith(rk + '/')) continue;
    // 取最长前缀：父根与子根都在时按子根算（相对路径更短、更稳）
    if (rk.length > bestLen) {
      best = r;
      bestLen = rk.length;
    }
  }
  return best;
}

/**
 * 这个目录需不需要新加一个根。返回 `null` = 不用加。
 *
 * 三种「不用加」都必须守住：已有完全相同的根、已被父根/data 覆盖、已到上限。
 */
export function rootForDir(dir, ctx) {
  const p = String(dir ?? '').trim();
  if (!p) return null;
  const key = monitorPathKey(p);
  if (!key) return null;
  const roots = Array.isArray(ctx?.roots) ? ctx.roots : [];
  const foldCase = !!ctx?.foldCase;
  if (roots.some((r) => monitorPathKey(r?.path, { foldCase }) === monitorPathKey(p, { foldCase }))) {
    return null;
  }
  // 上面那条相等判断必须先跑：fileRefOf 对“路径正好等于根”返回 abs
  const ref = fileRefOf(p, { dataDir: ctx?.dataDir, roots, foldCase });
  if (ref.kind !== 'abs') return null;
  if (roots.length >= MAX_AUTO_ROOTS) return null;
  return { id: rootIdFor(p), label: baseName(p), path: p };
}

/**
 * 监控目录 → 媒体路径根。返回新清单；`null` 表示一个都不用加（调用方别写配置）。
 *
 * 这是「静默建根」的实现：用户添加监控目录时什么都没看见，
 * 但他导入的音频从此都是「根 + 相对路径」，换机器重指这个目录就能复活。
 */
export function rootsWithMonitorDirs(monitorDirs, ctx) {
  const next = [...(Array.isArray(ctx?.roots) ? ctx.roots : [])];
  let changed = false;
  for (const d of Array.isArray(monitorDirs) ? monitorDirs : []) {
    const add = rootForDir(d, { ...ctx, roots: next });
    if (!add) continue;
    next.push(add);
    changed = true;
  }
  return changed ? next : null;
}

/**
 * 收集“不在任何根下、且至少有一个文件真实存在”的目录。
 *
 * 只认存在的文件：路径全失效的保持 `abs`，界面标“缺失”让用户重指；
 * 给它们建根只会让界面出现一堆指向空气的“根已失效”。
 */
export function absDirsOf(paths, ctx) {
  const roots = Array.isArray(ctx?.roots) ? ctx.roots : [];
  const foldCase = !!ctx?.foldCase;
  const exists = typeof ctx?.exists === 'function' ? ctx.exists : () => true;
  const seen = new Set();
  const out = [];
  for (const raw of Array.isArray(paths) ? paths : []) {
    const p = String(raw ?? '').trim();
    if (!p) continue;
    if (!exists(p)) continue;
    const ref = fileRefOf(p, { dataDir: ctx?.dataDir, roots, foldCase });
    if (ref.kind !== 'abs') continue;
    const dir = dirOf(p);
    if (!dir || dir === p) continue;
    const key = monitorPathKey(dir, { foldCase });
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(dir);
  }
  return out;
}

/**
 * 目录数超过上限时，向上合并到共同祖先。
 *
 * 每轮找“同一个父目录下兄弟最多”的那一组，合成父目录；父目录是盘符根 / UNC 根时跳过。
 * 合不动就停 —— 宁可多几个根，也不要为了凑数把 `C:\` 变成根。
 */
export function clusterDirs(dirs, maxRoots) {
  const dedupe = (arr) => {
    const seen = new Set();
    const out = [];
    for (const d of arr) {
      const k = monitorPathKey(d);
      if (!k || seen.has(k)) continue;
      seen.add(k);
      out.push(d);
    }
    return out;
  };

  let cur = dedupe(Array.isArray(dirs) ? dirs : []);
  const limit = Math.max(1, Number(maxRoots) || 1);

  while (cur.length > limit) {
    const byParent = new Map();
    for (const d of cur) {
      const parent = dirOf(d);
      if (!parent || parent === d || isFilesystemRoot(parent)) continue;
      const list = byParent.get(parent);
      if (list) list.push(d);
      else byParent.set(parent, [d]);
    }

    let bestParent = null;
    let bestCount = 1;
    for (const [parent, kids] of byParent) {
      if (kids.length > bestCount) {
        bestParent = parent;
        bestCount = kids.length;
      }
    }
    if (!bestParent) break;

    const merged = new Set(byParent.get(bestParent) || []);
    cur = cur.filter((d) => !merged.has(d));
    cur.push(bestParent);
    cur = dedupe(cur);
  }

  return cur;
}

/**
 * 算出这次该新增哪些根。
 *
 * 不写配置、不碰 JSON：调用方拿到结果后自己 `configStore.update(...)`，
 * 再对受影响的 track 触发 `syncTrackJson`。
 */
export function planRootsMigration(paths, ctx) {
  const roots = Array.isArray(ctx?.roots) ? ctx.roots : [];
  const budget = Math.max(0, MAX_AUTO_ROOTS - roots.length);
  const maxRoots = Math.min(Number(ctx?.maxRoots) || 20, budget || 0);

  const absDirs = absDirsOf(paths, ctx);
  if (!absDirs.length || budget === 0) {
    return { roots: [], dirs: [], skippedByLimit: absDirs.length };
  }

  const clustered = clusterDirs(absDirs, maxRoots);
  const added = [];
  let skippedByLimit = 0;

  for (const dir of clustered) {
    if (roots.length + added.length >= MAX_AUTO_ROOTS) {
      skippedByLimit += 1;
      continue;
    }
    const root = rootForDir(dir, {
      dataDir: ctx?.dataDir,
      roots: [...roots, ...added],
      foldCase: !!ctx?.foldCase,
    });
    if (root) added.push(root);
  }

  return { roots: added, dirs: clustered, skippedByLimit };
}

/** 多组路径去重合并（track.file_path 与 recording.file_path 都要算） */
export function mergePaths(...groups) {
  const out = [];
  const seen = new Set();
  for (const group of groups) {
    for (const v of Array.isArray(group) ? group : []) {
      const p = String(v ?? '').trim();
      if (!p || seen.has(p)) continue;
      seen.add(p);
      out.push(p);
    }
  }
  return out;
}
