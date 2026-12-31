import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { app, session } from 'electron';

/**
 * 磁盘上的「可清理物」统计与清理：渲染缓存、运行日志。
 *
 * ## 为什么统计要异步
 *
 * `Code Cache` 在长期使用的机器上有两三千个文件，`fs.statSync` 逐个走完要接近 1 秒 ——
 * 那是主进程，同步走等于整窗卡住。这里全部用 `fsp`，调用方（选项面板）能先画出「统计中…」。
 *
 * ## 为什么渲染缓存不设上限
 *
 * Chromium 只给「读总大小 / 整套清空」，没有「淘汰最老的一条」。所谓限额只能实现成
 * 「超了就全清」，而实测它在几百 MB 就稳定下来（90 天以上的条目一个都没有，内核自己会 TTL +
 * 水位驱逐）。加一个永远不会响的阈值，只会让人以为这里需要调。
 *
 * ## 口径
 *
 * 全部用**逻辑大小**（`st.size`），和资源管理器「大小」列一致。
 * 实际占盘会小一截（Chromium 的 `data_*` 块文件是稀疏的）—— 这个差异不跟用户解释，
 * 解释只会制造「到底信哪个数字」的困惑。
 */

export interface DirUsage {
  files: number;
  bytes: number;
  dir: string;
}

async function usage(dir: string): Promise<DirUsage> {
  let files = 0;
  let bytes = 0;
  async function walk(d: string): Promise<void> {
    let ents: fs.Dirent[] = [];
    try {
      ents = await fsp.readdir(d, { withFileTypes: true });
    } catch {
      return; // 目录不存在 / 没权限：按 0 算，不抛
    }
    for (const e of ents) {
      const abs = path.join(d, e.name);
      if (e.isDirectory()) {
        await walk(abs);
        continue;
      }
      if (!e.isFile()) continue;
      try {
        const st = await fsp.stat(abs);
        files += 1;
        bytes += st.size;
      } catch {
        /* 统计途中被删了 */
      }
    }
  }
  await walk(dir);
  return { files, bytes, dir };
}

/* ---------------- 渲染缓存 ---------------- */

export interface RenderCacheStats {
  /** HTTP 缓存（Cache 目录） */
  httpBytes: number;
  httpFiles: number;
  codeBytes: number;
  codeFiles: number;
  totalBytes: number;
  /** 「打开目录」用：userData */
  dir: string;
}

export async function cacheStats(): Promise<RenderCacheStats> {
  const ud = app.getPath('userData');
  /**
   * 两个目录都**walk**，不用 `session.getCacheSize()`。
   *
   * 实测同一个库：`getCacheSize()` 报 138MB，而 `Cache` 目录的逻辑大小是 409MB ——
   * 前者是内核自己的计账（惰性删除过的条目已经不算，文件却还在盘上）。
   * 面板上这两个数字必须和资源管理器「大小」列对得上，否则用户会觉得软件在瞎报。
   * 两个目录并行走，实测 <1s。
   */
  const [http, code] = await Promise.all([
    usage(path.join(ud, 'Cache')),
    usage(path.join(ud, 'Code Cache')),
  ]);
  return {
    httpBytes: http.bytes,
    httpFiles: http.files,
    codeBytes: code.bytes,
    codeFiles: code.files,
    totalBytes: http.bytes + code.bytes,
    dir: ud,
  };
}

/**
 * 清空渲染缓存。
 *
 * 必须走内核 API，不能自己删目录：删了 `Cache` 里的索引文件却留下 data 块，
 * Chromium 起来会认为缓存损坏、整盘重建，比不清还慢。
 *
 * 只碰 Cache / Code Cache —— `clearStorageData()` 会连 localStorage 一起清，
 * 那里面有跟随选择、波形上限，属于「设置」不是「缓存」，绝不能进这个函数。
 */
export async function cacheClear(): Promise<{ ok: boolean } & RenderCacheStats> {
  const ses = session.defaultSession;
  let ok = true;
  try {
    await ses.clearCache();
  } catch {
    ok = false;
  }
  try {
    await ses.clearCodeCaches({});
  } catch {
    ok = false;
  }
  return { ok, ...(await cacheStats()) };
}

/* ---------------- 运行日志 ---------------- */

/** 日志目录：userData/logs（打包版唯一）+ 仓库/logs（开发版的 boot.log） */
function logDirs(): string[] {
  const dirs = [path.join(app.getPath('userData'), 'logs')];
  const dev = path.join(app.getAppPath(), 'logs');
  if (path.resolve(dev) !== path.resolve(dirs[0])) dirs.push(dev);
  return dirs;
}

const LOG_NAME = /\.log(\.\d+)?$/i;

/** 日志文件清单（两份目录合并，同名的只算一次） */
async function logFiles(): Promise<{ files: number; bytes: number; dirs: string[] }> {
  const seen = new Set<string>();
  let files = 0;
  let bytes = 0;
  const dirs = logDirs();
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue; // 打包版仓库路径在 asar 里，读不到是正常的
    }
    for (const n of names) {
      if (!LOG_NAME.test(n)) continue;
      const abs = path.join(dir, n);
      if (seen.has(abs)) continue;
      seen.add(abs);
      try {
        const st = await fsp.stat(abs);
        files += 1;
        bytes += st.size;
      } catch {
        /* ignore */
      }
    }
  }
  return { files, bytes, dirs };
}

export async function logsStats() {
  const { files, bytes, dirs } = await logFiles();
  return { files, bytes, dirs, dir: dirs[0] };
}

/**
 * 清空全部日志（含 `.1` 轮转文件）。
 *
 * 删得掉：日志是 `appendFileSync` 每次开/关句柄，不长期占用文件，
 * Windows 下不会 EBUSY。删完下一行日志会重建一个 0 字节文件，这是正常的 ——
 * 别为此写「保留当前一份」的特例，那种特例只会让用户觉得没清干净。
 */
export async function logsClear() {
  const { dirs } = await logFiles();
  let removed = 0;
  const failed: string[] = [];
  for (const dir of dirs) {
    let names: string[] = [];
    try {
      names = await fsp.readdir(dir);
    } catch {
      continue;
    }
    for (const n of names) {
      if (!LOG_NAME.test(n)) continue;
      try {
        await fsp.rm(path.join(dir, n), { force: true });
        removed += 1;
      } catch {
        failed.push(n);
      }
    }
  }
  return { removed, failed, ...(await logsStats()) };
}

/* ---------------- SQLite ---------------- */

/** 数据库三个文件的总大小（主文件 + WAL + SHM） */
export function dbStats(dbPath: string) {
  const files = [dbPath, `${dbPath}-wal`, `${dbPath}-shm`].map((p) => {
    let bytes = 0;
    try {
      bytes = fs.statSync(p).size;
    } catch {
      bytes = 0;
    }
    return { path: p, bytes };
  });
  const main = files[0].bytes;
  const wal = files[1].bytes;
  return { mainBytes: main, walBytes: wal, totalBytes: main + wal + files[2].bytes, path: dbPath };
}
