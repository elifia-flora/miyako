/**
 * monitor.ts — 「监控指定路径的文件变化」的主进程服务。
 *
 * 一句话：**看着几个目录，把新出现的音频走和拖放完全同一条管线登记进库**。
 *
 * 几条不肯让步的约束（对应需求里的数据安全 / 异常处理）：
 *
 * 1. **不另写一套导入。** 登记一律进 `importDroppedAudio()`。那一条里已经有
 *    哈希、格式探测、录音版本、空壳撤回，以及「和手工登记同一个出口」的 JSON 镜像。
 *    再写一条平行管线，迟早有一边漏掉镜像，换机器就丢数据。
 * 2. **不覆盖用户改过的档案。** 已存在的作品只做两件事：不动，或者「文件挪了位置」
 *    时把那份记录的路径改过去（内容哈希不变）。绝不因为扫到同名文件就重建一份。
 * 3. **不因为文件消失就删档案。** 扫描只增加信息，不删。用户要删只有他自己点。
 * 4. **不在文件没写完时读它。** 见 `waitStable` 与 `importOne` 里「算哈希前后各 stat 一次」。
 *
 * 为什么不用 `fs.watch(dir, { recursive: true })`：
 *   Linux 的 inotify 不支持递归（Node 会直接抛 ERR_FEATURE_UNAVAILABLE_ON_PLATFORM），
 *   Windows/macOS 行为细节也不同。所以这里**每个子目录各挂一个 watcher**，
 *   在三平台上语义一致；目录被新建 / 删掉时由结构脉冲重新对账（`syncWatchers`）。
 *   代价是目录特别多时 watcher 也多，所以有 `MAX_WATCH_DIRS` 兜底 ——
 *   超标就只靠定期全量扫描，功能不残。
 */
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import path from 'node:path';
import { shell } from 'electron';
import type Database from 'better-sqlite3';
import type {
  FolderScanResult,
  MonitorDirConfig,
  MonitorDuplicate,
  MonitorDirState,
  MonitorSnapshot,
  MonitorStatus,
} from '../shared/types';
import { isAudioPath } from '../shared/audiodrop.js';
import {
  EventBatcher,
  STABILITY,
  StabilityTracker,
  deriveStatus,
  dirIdFor,
  dupKeyFor,
  foldCaseFor,
  intervalMs,
  isDupIgnored,
  mediaClass,
  monitorPathKey,
  normalizeMonitorDir,
  normalizeMonitorConfig,
  stabilityPlan,
  statusTone,
  withIgnoredDup,
} from '../shared/monitor.js';
import type { Ctx } from './ipc/audio';
import { importDroppedAudio, probePatch } from './ipc/dropaudio';
import { attachQualityFile } from './ipc/audiomerge';
import { hashFile } from './ipc/filehash';
import { saveRecording } from './ipc/recording';
import { softDeleteTrack } from './ipc/tracks';

/* ---------------- 参数 ---------------- */

/**
 * 稳定性采样：**不再固定 300ms**。间隔与超时由 `stabilityPlan()` 按文件体积 + 盘速给，
 * 判据仍是「连续三次读数一致」（见 shared/monitor.js 里那段说明）。
 */

/** 事件防抖：安静 400ms 算一次操作结束，最长等 2.5s（边下边写的文件不能无限等） */
const QUIET_MS = 400;
const MAX_WAIT_MS = 2500;

/**
 * 目录结构变化的合并窗口。从 350ms 放宽到 1200ms 的理由：
 * 结构事件现在**不再走整棵树**（只 stat 事件点名的那个路径），所以放宽不会漏掉东西；
 * 而写 `.jpg`/`.srt` 的程序往往几百毫秒一次，350ms 会让脉冲一直连着触发。
 */
const STRUCTURE_MS = 1200;

/** 「目录刚才不见了、现在回来没有」的巡检间隔 */
const HEALTH_MS = 10_000;

/** 同时跑两个目录的活。再多就是在和播放抢 IO，音乐库用不着这么急 */
const PARALLEL_DIRS = 2;

/** 一个目录树的 watcher 上限。超了就只靠定期扫描，功能不残，只是发现得慢 */
const MAX_WATCH_DIRS = 4000;

/** 一次扫描最多收多少个音频（防呆：用户把整个盘根目录加进来时不要瞬间把库塞爆） */
const MAX_SCAN_FILES = 50_000;

/** 「导入文件夹」一次最多交回多少条给预览弹窗（那弹窗是逐行渲染的） */
export const MAX_FOLDER_IMPORT = 2000;

/** 并发广播的最小间隔：扫描时状态每 25 个文件变一次，别把 IPC 打满 */
const BROADCAST_MS = 200;

const LOG_MAX_BYTES = 2 * 1024 * 1024;

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/* ---------------- 类型 ---------------- */

type Job = { kind: 'scan'; root: string } | { kind: 'paths'; paths: string[] };

type ImportOutcome = 'added' | 'moved' | 'dup' | 'skipped' | 'failed';

/** 库里那一条同哈希的记录 */
interface HashHit {
  recordingId: string | null;
  trackId: string;
  title: string;
  filePath: string;
}

interface DirRuntime {
  id: string;
  cfg: MonitorDirConfig;
  /** 最近一次检查时根目录还在不在。快照只读这个值，不在快照里 stat（断掉的网络盘会卡界面） */
  exists: boolean;
  /** 被判「读不了」的根目录（无权限）。和「不存在」分开记：一个能自己好，一个多半要等盘 */
  denied: boolean;
  failed: boolean;
  /** watchedDir（路径键）→ watcher */
  watchers: Map<string, fs.FSWatcher>;
  scanTimer: NodeJS.Timeout | null;
  flushTimer: NodeJS.Timeout | null;
  structureTimer: NodeJS.Timeout | null;
  /** 这一轮结构脉冲要检查的目录（事件点名的那些）；空集合 + `pulseFull` 表示不知道改了什么 */
  pulseDirs: Set<string>;
  /** 事件里没带名字（`name === null`）时只能整树对账 */
  pulseFull: boolean;
  batcher: EventBatcher;
  jobs: Job[];
  busy: boolean;
  scanning: boolean;
  /** 正在处理中的路径键：同一个文件不许被两路同时处理 */
  inflight: Set<string>;
  /** 「算哈希时文件还在变」的重试次数，按路径键。到上限就记错误，别一直重读一个大文件 */
  retries: Map<string, number>;
  /** 正在跑的那轮扫描的根（路径键）；同一根不重复排，避免连点扫出两轮 */
  scanRoot: string | null;
  lastScanAt: number | null;
  lastError: string | null;
  added: number;
  moved: number;
  skipped: number;
  failedCount: number;
  /** 已经对过账的目录树（避免每次事件都整树走一遍） */
  knownDirs: Set<string>;
  removed: boolean;
  warnedTooMany: boolean;
}

export interface MonitorDeps {
  ctx: Ctx;
  /** 配置唯一读写方（RULES §32）。监控目录就存在 config.json 的 `monitor` 段 */
  cfg: {
    get(): { monitor: { dirs: MonitorDirConfig[] }; audioImport?: { policy?: string } };
    update(patch: any): unknown;
    file: string;
  };
  /** 每次写完一件作品都要镜像回 data/tracks/*.json —— 由 index.ts 注入，别在这里另开一条 */
  syncJson: (trackId: string) => void;
  /** 状态变了就往渲染层推一份快照 */
  broadcast: (snap: MonitorSnapshot) => void;
  /** 日志目录（userData/logs）。主进程统一放这儿 */
  logDir: string;
}

/* ---------------- 扫描工具（也给「导入文件夹」用） ---------------- */

interface WalkResult {
  dirs: string[];
  files: string[];
  truncated: boolean;
}

/**
 * 走一棵目录树，收子目录与音频文件。
 *
 * 规则：
 *   - **不跟随符号链接**（`Dirent` 上 symlink 既不 isDirectory 也不 isFile）。
 *     跟随会在 `a/b -> ..` 这种地方转圈，也会把监控目录以外的库扫进来。
 *   - 跳过以 `.` 开头的子目录：那是 `.git`、`.Trash`、macOS 的 `._*` 这类东西。
 *   - 读不了的子目录直接跳过（没权限的目录不该让整次扫描失败）。
 *   - 到了上限就收手，把 `truncated` 报上去，让用户知道「还没扫完」。
 *
 * `wantFiles: false` 只用来对账 watcher —— 那时一个文件名都不需要，
 * 别为了一次「有没有新子目录」去把整棵树的 Dirent 都过一遍分类。
 */
export async function walkTree(
  root: string,
  { limit = MAX_SCAN_FILES, wantFiles = true } = {}
): Promise<WalkResult> {
  const dirs: string[] = [];
  const files: string[] = [];
  const stack: string[] = [root];
  let truncated = false;
  while (stack.length) {
    const dir = stack.pop()!;
    let entries: fs.Dirent[];
    try {
      entries = await fsp.readdir(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    dirs.push(dir);
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name.startsWith('.')) continue;
        stack.push(full);
      } else if (wantFiles && e.isFile() && isAudioPath(full)) {
        if (files.length >= limit) {
          truncated = true;
          break;
        }
        files.push(full);
      }
    }
    if (truncated) break;
  }
  return { dirs, files, truncated };
}

/**
 * 「导入文件夹」：扫出这个目录里**库里还没有的**音频，交给预览弹窗。
 *
 * 这里只按**路径**判已登记，不算哈希 —— 目的是快。真正的去重（同字节不同路径）
 * 仍然在用户确认之后的 `importDroppedAudio` 里做，那条路才是写库的。
 * 所以这里「漏判」只是让预览里多出现一行「已登记」，不会造成重复档案。
 */
export async function scanFolderForImport(
  ctx: Ctx,
  input: { path?: unknown; recursive?: unknown; limit?: unknown }
): Promise<FolderScanResult> {
  const raw = String(input?.path ?? '').trim();
  const empty: FolderScanResult = { paths: [], scanned: 0, skipped: 0, truncated: false, error: null };
  if (!raw) return { ...empty, error: 'mon.err.emptyPath' };
  const root = path.resolve(raw);
  let st: fs.Stats;
  try {
    st = await fsp.stat(root);
  } catch (err: any) {
    const code = err?.code === 'EACCES' || err?.code === 'EPERM' ? 'mon.err.dirDenied' : 'mon.err.dirMissing';
    return { ...empty, error: code };
  }
  if (!st.isDirectory()) return { ...empty, error: 'mon.err.notDir' };

  const limit = Math.max(1, Math.min(MAX_SCAN_FILES, Number(input?.limit) || MAX_FOLDER_IMPORT));
  const registered = registeredPaths(ctx.db);
  const fold = foldCaseFor(process.platform);

  /**
   * `recursive === false` 时只扫顶层。
   * 用同一个 walkTree 收顶层文件、但只把根目录压进栈，行为就是「只看一层」。
   */
  const recursive = input?.recursive !== false;
  let files: string[] = [];
  let truncated = false;
  if (recursive) {
    const walked = await walkTree(root, { limit: limit * 4 });
    files = walked.files;
    truncated = walked.truncated;
  } else {
    try {
      const entries = await fsp.readdir(root, { withFileTypes: true });
      files = entries.filter((e) => e.isFile() && isAudioPath(e.name)).map((e) => path.join(root, e.name));
    } catch (err: any) {
      const code = err?.code === 'EACCES' || err?.code === 'EPERM' ? 'mon.err.dirDenied' : 'mon.err.dirMissing';
      return { ...empty, error: code };
    }
  }

  const out: string[] = [];
  let skipped = 0;
  for (const f of files) {
    const key = monitorPathKey(f, { foldCase: fold });
    if (registered.has(key)) {
      skipped++;
      continue;
    }
    if (out.length >= limit) {
      truncated = true;
      break;
    }
    out.push(f);
  }
  return { paths: out, scanned: files.length, skipped, truncated, error: null };
}

/** 库里所有「有文件路径」的记录，按路径键索引。扫描时用它快速跳过没动过的文件 */
function registeredPaths(db: Database.Database): Set<string> {
  const fold = foldCaseFor(process.platform);
  const out = new Set<string>();
  const rows = db
    .prepare(
      `SELECT file_path AS p FROM recording WHERE deleted_at IS NULL AND file_path IS NOT NULL AND file_path <> ''
       UNION ALL
       SELECT file_path AS p FROM track WHERE deleted_at IS NULL AND file_path IS NOT NULL AND file_path <> ''`
    )
    .all() as { p: string }[];
  for (const r of rows) out.add(monitorPathKey(r.p, { foldCase: fold }));
  return out;
}

/* ---------------- 服务 ---------------- */

export class MonitorService {
  private deps: MonitorDeps;
  private dirs = new Map<string, DirRuntime>();
  private dups = new Map<string, MonitorDuplicate>();
  /** 「已有更高音质、未登记」提示过的路径（只在本次进程内，避免周期扫描刷日志） */
  private skippedLower = new Set<string>();
  private fold: boolean;
  private stopped = false;
  private active = 0;
  private healthTimer: NodeJS.Timeout | null = null;
  private broadcastTimer: NodeJS.Timeout | null = null;
  /**
   * 最近实测的读吞吐（字节/秒，EMA）。只用来判「这块盘快不快」，进而决定稳定性采样间隔。
   * 放在服务上而不是每个目录：同一台机器上几个监控目录几乎总是同一批盘。
   * 0 = 还没量过，按 normal 处理。
   */
  private readBps = 0;
  readonly logFile: string;

  constructor(deps: MonitorDeps) {
    this.deps = deps;
    this.fold = foldCaseFor(process.platform);
    this.logFile = path.join(deps.logDir, 'monitor.log');
  }

  /* ---- 生命周期 ---- */

  /**
   * 启动：把配置里的目录一个一个接回来。
   *
   * 注意这里**不串行 await**：一个目录在慢速网络盘上卡 5 秒，不该拖着另外几个不干活。
   * 每个目录自己出错自己记状态，单个目录失败不影响别的（需求 2.5）。
   */
  start(): void {
    const { dirs } = this.deps.cfg.get().monitor;
    for (const cfg of dirs) this.adopt(cfg);
    this.healthTimer = setInterval(() => void this.health(), HEALTH_MS);
    if (typeof this.healthTimer.unref === 'function') this.healthTimer.unref();
    this.broadcast();
  }

  /** 退出前必须走一次：不关 watcher 会拖住进程，不清定时器会继续扫盘 */
  dispose(): void {
    if (this.stopped) return;
    this.stopped = true;
    if (this.healthTimer) clearInterval(this.healthTimer);
    this.healthTimer = null;
    if (this.broadcastTimer) clearTimeout(this.broadcastTimer);
    this.broadcastTimer = null;
    for (const rt of this.dirs.values()) {
      rt.removed = true;
      this.closeWatchers(rt);
      this.clearTimers(rt);
      rt.batcher.clear();
      rt.jobs.length = 0;
    }
    this.log(null, '监控服务已停止');
  }

  /* ---- 对外：快照 ---- */

  snapshot(): MonitorSnapshot {
    const dirs: MonitorDirState[] = [];
    for (const rt of this.dirs.values()) {
      const status = this.statusOf(rt);
      dirs.push({
        ...rt.cfg,
        ignoredDup: [...rt.cfg.ignoredDup],
        status,
        tone: statusTone(status),
        lastScanAt: rt.lastScanAt,
        lastError: rt.lastError,
        scanning: rt.scanning,
        queued: this.queueDepth(rt),
        added: rt.added,
        skipped: rt.skipped,
        failed: rt.failedCount,
      });
    }
    return {
      dirs,
      duplicates: [...this.dups.values()].sort((a, b) => b.at - a.at),
      configPath: this.deps.cfg.file,
      logPath: this.logFile,
    };
  }

  /**
   * 状态只从**记录下来的**事实推导，**不在这里 stat**。
   *
   * 快照会被每次广播和每个 IPC 调用同步算一遍；在快照里 stat 一个断掉的网络盘
   * 会让整个界面卡住几秒。目录在不在由 `checkRoot` / `health` 定期更新 `rt.exists`，
   * 这里只读缓存。
   */
  private statusOf(rt: DirRuntime): MonitorStatus {
    return deriveStatus({
      enabled: rt.cfg.enabled,
      exists: rt.exists,
      denied: rt.denied,
      failed: rt.failed,
      scanning: rt.scanning,
      lastScanAt: rt.lastScanAt,
    });
  }

  private queueDepth(rt: DirRuntime): number {
    let n = rt.batcher.size;
    for (const j of rt.jobs) n += j.kind === 'paths' ? j.paths.length : 1;
    return n;
  }

  /** 某个路径落在哪个监控目录下面（最长前缀赢）。重复条目要归属到发现它的那个目录 */
  private dirIdOfPath(p: string): string | null {
    const key = this.pkey(p);
    let best: { id: string; len: number } | null = null;
    for (const rt of this.dirs.values()) {
      const root = this.pkey(rt.cfg.path);
      if (key === root || key.startsWith(root.endsWith('/') ? root : `${root}/`)) {
        if (!best || root.length > best.len) best = { id: rt.id, len: root.length };
      }
    }
    return best?.id ?? null;
  }

  /**
   * 从库本身重建「重复文件」清单 —— 这是「稍后提醒」能跨重启的唯一办法。
   *
   * 为什么不把清单写进 config.json：它可以从库里推出来（同一哈希出现两次以上），
   * 写一份就等于多一份可能与库不同步的真相。每轮扫描结束时重算一次，
   * 顺带把已经被处理掉的（文件没了 / 登记删了 / 用户点了忽略）条目清掉。
   *
   * 谁算「新的那份」：`added_at` 最晚的那条 —— 用户认定的重复通常是后来才进库的，
   * 界面上「与『X』相同」指的就是先有的那份。
   */
  private rebuildDuplicates(rt: DirRuntime): void {
    const db = this.deps.ctx.db;
    type Row = { hash: string; trackId: string; title: string; path: string; at: number };
    let rows: Row[] = [];
    try {
      rows = db
        .prepare(
          `SELECT r.file_hash AS hash, r.track_id AS trackId, t.title AS title,
                  r.file_path AS path, r.added_at AS at
             FROM recording r JOIN track t ON t.id = r.track_id
            WHERE r.deleted_at IS NULL AND t.deleted_at IS NULL
              AND r.file_hash IS NOT NULL AND r.file_path IS NOT NULL AND r.file_path <> ''`
        )
        .all() as Row[];
    } catch (err: any) {
      this.log(rt, `重建重复清单失败：${err?.message ?? err}`);
      return;
    }

    const byHash = new Map<string, Row[]>();
    for (const r of rows) {
      const list = byHash.get(r.hash);
      if (list) list.push(r);
      else byHash.set(r.hash, [r]);
    }

    /** 这一轮算出来的、属于本目录的有效条目 */
    const fresh = new Map<string, { path: string; hash: string; trackId: string; trackTitle: string; existingTitle: string; existingPath: string; at: number }>();
    for (const [hash, list] of byHash) {
      if (list.length < 2) continue;
      /**
       * 同一件作品下的多个录音行也可能是同一份文件（用户手动挂了两次）。
       * 那不是「另一个位置的重复副本」，不该提醒 —— 必须是**两个不同路径**才算。
       */
      const paths = new Set(list.map((r) => this.pkey(r.path)));
      if (paths.size < 2) continue;
      const sorted = [...list].sort((a, b) => (b.at || 0) - (a.at || 0));
      const newest = sorted[0];
      if (this.dirIdOfPath(newest.path) !== rt.id) continue;
      const key = dupKeyFor(hash, newest.path, { foldCase: this.fold });
      if (!key || isDupIgnored(rt.cfg, key)) continue;
      const older = sorted.find((r) => this.pkey(r.path) !== this.pkey(newest.path))!;
      fresh.set(key, {
        path: newest.path,
        hash,
        trackId: newest.trackId,
        trackTitle: newest.title,
        existingTitle: older.title,
        existingPath: older.path,
        at: 0,
      });
    }

    // 清掉这个目录下已经失效的（处理过、文件没了、被忽略了）
    for (const [key, d] of [...this.dups]) {
      if (d.dirId !== rt.id) continue;
      if (!fresh.has(key)) this.dups.delete(key);
    }
    // 补上这轮新算出来的；已有的保留原发现时间，别把「刚发现」刷新成永远最新
    for (const [key, d] of fresh) {
      if (this.dups.has(key)) continue;
      this.dups.set(key, { key, dirId: rt.id, ...d, at: Date.now() });
    }
  }

  /* ---- 对外：增删改 ---- */

  /**
   * 加一条监控。路径**原样保留**（只 trim），不做跨平台改写 ——
   * 用户选的是 `K:\Music`，界面显示和配置文件里就都该是 `K:\Music`。
   *
   * 允许加一个现在不存在的路径：外接盘没挂上、网络盘没连上都是常态，
   * 状态会显示「目录不存在」，盘回来之后自动接上（`health`）。
   */
  add(rawPath: string): MonitorSnapshot {
    const p = String(rawPath ?? '').trim();
    if (!p) throw new Error('mon.err.emptyPath');
    for (const rt of this.dirs.values()) {
      if (monitorPathKey(rt.cfg.path, { foldCase: this.fold }) === monitorPathKey(p, { foldCase: this.fold })) {
        throw new Error('mon.err.dupPath');
      }
    }
    const cfg = normalizeMonitorDir({ path: p, id: dirIdFor(p, { foldCase: this.fold }) }, { foldCase: this.fold });
    if (!cfg) throw new Error('mon.err.emptyPath');
    /**
     * **先写盘，再开始监控。** 反过来的话，写盘失败（磁盘满、config 只读）时
     * 用户看到的是「加上了」、监控也真在跑，但重启后就消失了 ——
     * 这种「看起来成功、实际没存」的状态比直接报错更难查。
     */
    this.persistList([...this.dirs.values()].map((r) => r.cfg).concat(cfg));
    this.adopt(cfg);
    this.log(null, `新增监控目录：${p}`);
    this.broadcast();
    return this.snapshot();
  }

  remove(id: string): MonitorSnapshot {
    const rt = this.dirs.get(id);
    if (rt) {
      // 同上：先确认已经从配置里删掉了，再拆运行时。删不掉就什么都别动
      this.persistList([...this.dirs.values()].filter((r) => r.id !== id).map((r) => r.cfg));
      rt.removed = true;
      this.closeWatchers(rt);
      this.clearTimers(rt);
      rt.jobs.length = 0;
      rt.batcher.clear();
      this.dirs.delete(id);
      // 这个目录下的重复条目跟着走：那条提醒已经失去了对象
      for (const [k, d] of this.dups) if (d.dirId === id) this.dups.delete(k);
      this.log(null, `移除监控目录：${rt.cfg.path}`);
      this.broadcast();
    }
    return this.snapshot();
  }

  setEnabled(id: string, enabled: boolean): MonitorSnapshot {
    const rt = this.dirs.get(id);
    if (!rt || rt.cfg.enabled === enabled) return this.snapshot();
    const before = rt.cfg;
    rt.cfg = { ...rt.cfg, enabled };
    try {
      this.persist();
    } catch (err) {
      rt.cfg = before; // 没存进去就别装作暂停/恢复了
      throw err;
    }
    if (!enabled) {
      this.closeWatchers(rt);
      this.clearTimers(rt);
      rt.jobs.length = 0;
      rt.batcher.clear();
      rt.knownDirs.clear();
      rt.lastError = null;
      this.log(rt, '已暂停');
    } else {
      // 暂停期间的变化没人看着，恢复时补一次全量
      this.log(rt, '已恢复');
      void this.activate(rt, true);
    }
    this.broadcast();
    return this.snapshot();
  }

  update(id: string, patch: { path?: unknown; intervalMin?: unknown; scanOnStart?: unknown }): MonitorSnapshot {
    const rt = this.dirs.get(id);
    if (!rt) return this.snapshot();
    const before = rt.cfg;
    let next = normalizeMonitorDir(
      {
        ...before,
        path: patch.path === undefined ? before.path : String(patch.path),
        intervalMin: patch.intervalMin === undefined ? before.intervalMin : patch.intervalMin,
        scanOnStart: patch.scanOnStart === undefined ? before.scanOnStart : patch.scanOnStart,
      },
      { foldCase: this.fold }
    );
    if (!next) throw new Error('mon.err.emptyPath');
    // 撞上另一条已有的目录：不接受，免得两个 watcher 抢同一个地方
    for (const other of this.dirs.values()) {
      if (other.id === id) continue;
      if (monitorPathKey(other.cfg.path, { foldCase: this.fold }) === monitorPathKey(next.path, { foldCase: this.fold })) {
        throw new Error('mon.err.dupPath');
      }
    }
    const pathChanged = monitorPathKey(before.path, { foldCase: this.fold }) !== monitorPathKey(next.path, { foldCase: this.fold });
    rt.cfg = next;
    try {
      this.persist();
    } catch (err) {
      rt.cfg = before;
      throw err;
    }
    if (pathChanged) {
      // 换了路径：旧的 watcher 与已知目录树全部作废，按新路径重建
      this.closeWatchers(rt);
      this.clearTimers(rt);
      rt.knownDirs.clear();
      rt.lastScanAt = null;
      rt.lastError = null;
      this.log(rt, `监控路径改为：${next.path}`);
      if (next.enabled) void this.activate(rt, true);
    } else {
      this.armScanTimer(rt);
    }
    this.broadcast();
    return this.snapshot();
  }

  /** 手动扫一遍。已经在排队就只保留一次 —— 连点不会扫出两轮 */
  scanNow(id: string): MonitorSnapshot {
    const rt = this.dirs.get(id);
    if (!rt) return this.snapshot();
    this.enqueueScan(rt, rt.cfg.path);
    return this.snapshot();
  }

  /**
   * 重复文件的四种处理。
   *
   * `unregister` 只删这次登记：
   *   曲目进归档（和用户自己点「删除作品」同一条路），**文件留在盘上**。
   *   同时把忽略键记下来 —— 不记的话下一次扫描又把这份文件当新文件登一遍，
   *   提醒永远弹不完（文件还在原地，哈希也没变）。
   * `trash` 把文件丢进系统回收站，再归档那条登记。
   * `delete` 是真删（`unlink`），界面上必须先二次确认 —— 这一步撤不回来。
   * `ignore` 记进这个目录的 `ignoredDup`，下次扫到不再打扰。
   */
  async resolveDuplicate(key: string, action: string): Promise<MonitorSnapshot> {
    const dup = this.dups.get(key);
    if (!dup) return this.snapshot();
    const rt = this.dirs.get(dup.dirId) ?? null;
    if (action === 'ignore') {
      if (rt) {
        rt.cfg = { ...rt.cfg, ignoredDup: withIgnoredDup(rt.cfg, key) };
        this.persist();
      }
      this.dups.delete(key);
      this.log(rt, `重复提醒已忽略：${dup.path}`);
      this.broadcast();
      return this.snapshot();
    }

    if (action === 'trash' || action === 'delete') {
      try {
        if (action === 'trash') await shell.trashItem(dup.path);
        else await fsp.unlink(dup.path);
      } catch (err: any) {
        // 文件动不了（被占用 / 没权限）：保留提醒，把原因写进状态，别假装处理完了
        this.noteError(rt, `处理重复文件失败：${dup.path} — ${err?.message ?? err}`);
        this.broadcast();
        return this.snapshot();
      }
      this.log(rt, action === 'trash' ? `重复文件已移入回收站：${dup.path}` : `重复文件已彻底删除：${dup.path}`);
    } else {
      // 仅删登记：文件留着，但「别再进库」这件事得记住
      if (rt) {
        rt.cfg = { ...rt.cfg, ignoredDup: withIgnoredDup(rt.cfg, key) };
        this.persist();
      }
      this.log(rt, `重复文件仅删登记（文件保留）：${dup.path}`);
    }

    if (dup.trackId) {
      try {
        /**
         * 只调 `softDeleteTrack`。**不要再补一次 `syncJson`** ——
         * 它内部已经「先写一份 JSON → 搬进 .archive」；事后再镜像一次
         * 会把刚归档的文件重新写回 data/tracks，等于没删。
         */
        softDeleteTrack(this.deps.ctx, dup.trackId);
      } catch (err: any) {
        this.noteError(rt, `删除登记失败：${dup.trackId} — ${err?.message ?? err}`);
      }
    }
    this.dups.delete(key);
    this.broadcast();
    return this.snapshot();
  }

  /* ---- 内部：接入一个目录 ---- */

  private adopt(cfg: MonitorDirConfig): DirRuntime {
    const rt: DirRuntime = {
      id: cfg.id,
      cfg,
      // 先当它是好的：activate → checkRoot 会立刻给出真实值（并广播一次）
      exists: true,
      denied: false,
      failed: false,
      watchers: new Map(),
      scanTimer: null,
      flushTimer: null,
      structureTimer: null,
      pulseDirs: new Set(),
      pulseFull: false,
      batcher: new EventBatcher({ quietMs: QUIET_MS, maxWaitMs: MAX_WAIT_MS }),
      jobs: [],
      busy: false,
      scanning: false,
      inflight: new Set(),
      retries: new Map(),
      scanRoot: null,
      lastScanAt: null,
      lastError: null,
      added: 0,
      moved: 0,
      skipped: 0,
      failedCount: 0,
      knownDirs: new Set(),
      removed: false,
      warnedTooMany: false,
    };
    this.dirs.set(rt.id, rt);
    if (cfg.enabled) void this.activate(rt, cfg.scanOnStart);
    return rt;
  }

  /**
   * 接上 watcher（必要时），并按需补一次全量扫描。
   *
   * 「启动时刷新」关掉时也要挂 watcher —— 那个复选框管的是「启动后要不要先扫一遍」，
   * 不是「要不要监控」。不挂 watcher 的话关掉它等于把整个功能关了。
   */
  private async activate(rt: DirRuntime, scan: boolean): Promise<void> {
    if (this.stopped || rt.removed || !rt.cfg.enabled) return;
    const ok = await this.checkRoot(rt);
    if (!ok) return;
    await this.watchTree(rt);
    this.armScanTimer(rt);
    if (scan) this.enqueueScan(rt, rt.cfg.path);
    else this.broadcast();
  }

  /** 根目录还在不在、能不能读。状态就写在这儿 */
  private async checkRoot(rt: DirRuntime): Promise<boolean> {
    try {
      const st = await fsp.stat(rt.cfg.path);
      if (!st.isDirectory()) {
        rt.exists = false;
        rt.failed = true;
        this.noteError(rt, `不是一个目录：${rt.cfg.path}`);
        return false;
      }
      rt.exists = true;
      rt.failed = false;
      rt.denied = false;
      return true;
    } catch (err: any) {
      const code = err?.code;
      if (code === 'EACCES' || code === 'EPERM') {
        rt.denied = true;
        rt.exists = true; // 目录在，只是读不了 —— 两种状态在界面上是不同的话
        this.noteError(rt, `无访问权限：${rt.cfg.path}`);
      } else {
        rt.exists = false;
        rt.failed = true;
        this.noteError(rt, `目录不存在或无法访问：${rt.cfg.path}`);
      }
      // 目录不在了就没什么可看的：把 watcher 收掉，省得一堆无效句柄
      this.closeWatchers(rt);
      this.clearScanTimer(rt);
      return false;
    }
  }

  /**
   * 给整棵树挂 watcher。先走一遍收集所有子目录，再逐个挂 ——
   * 走这一遍本来就要做（扫描也需要），所以不额外读盘。
   */
  private async watchTree(rt: DirRuntime): Promise<void> {
    let dirs: string[] = [];
    try {
      dirs = (await walkTree(rt.cfg.path, { wantFiles: false })).dirs;
    } catch {
      dirs = [rt.cfg.path];
    }
    if (!dirs.length) dirs = [rt.cfg.path];
    this.syncWatchers(rt, dirs);
  }

  /**
   * 对账：该挂的挂，该收的收。结构脉冲与每次全量扫描结束都会调它。
   * 同一目录重复调用是幂等的。
   */
  private syncWatchers(rt: DirRuntime, dirs: string[]): void {
    if (this.stopped || rt.removed) return;
    const want = new Set(dirs.map((d) => this.pkey(d)));
    for (const [key, w] of [...rt.watchers]) {
      if (!want.has(key)) {
        try {
          w.close();
        } catch {
          /* 已经死掉的句柄，关它会报错，忽略 */
        }
        rt.watchers.delete(key);
      }
    }
    for (const dir of dirs) {
      const key = this.pkey(dir);
      if (rt.watchers.has(key)) continue;
      if (rt.watchers.size >= MAX_WATCH_DIRS) {
        if (!rt.warnedTooMany) {
          rt.warnedTooMany = true;
          this.noteError(rt, `子目录超过 ${MAX_WATCH_DIRS} 个，改为只靠定期扫描发现变化`);
        }
        break;
      }
      this.addWatcher(rt, dir);
    }
    rt.knownDirs = want;
  }

  private addWatcher(rt: DirRuntime, dir: string): void {
    try {
      // persistent:false —— watcher 不许拖住进程退出；主进程有窗口在，事件照收
      const w = fs.watch(dir, { persistent: false }, (ev, name) => this.onFsEvent(rt, dir, ev, name));
      w.on('error', (err: any) => {
        this.noteError(rt, `监控失败（${dir}）：${err?.message ?? err}`);
        try {
          w.close();
        } catch {
          /* ignore */
        }
        rt.watchers.delete(this.pkey(dir));
      });
      rt.watchers.set(this.pkey(dir), w);
    } catch (err: any) {
      const code = err?.code;
      if (code === 'ENOENT') {
        // 目录刚好被删：正常，结构脉冲会再对账一次
        return;
      }
      rt.failed = true;
      this.noteError(rt, `无法监控 ${dir}：${err?.message ?? err}`);
    }
  }

  /* ---- 内部：文件系统事件 ---- */

  /**
   * 一个 watcher 的回调。**这里不许做耗时的事**（需求 2.6.2 第一条）：
   * 只把路径记进防抖表就返回，真正的活由 `armFlush` 之外的队列去干。
   */
  private onFsEvent(rt: DirRuntime, dir: string, ev: string, name: string | Buffer | null): void {
    if (this.stopped || rt.removed || !rt.cfg.enabled) return;
    /**
     * `name` 为 null 是合法情况：部分平台/部分事件不报名字。
     * 这时没法知道是哪个文件 → 整目录补扫一次（比对已知路径，代价可控）。
     */
    if (!name) {
      this.scheduleStructurePulse(rt, null);
      return;
    }
    const full = path.join(dir, String(name));
    if (isAudioPath(full)) {
      rt.batcher.push(full, Date.now());
      this.armFlush(rt);
      return;
    }
    /**
     * 不是音频：可能是子目录被新建 / 删除 / 改名 —— 也可能只是有人写了一张封面。
     * 只把**这个路径**交给脉冲，由它 stat 一下决定要不要对账，绝不整树重扫。
     */
    this.scheduleStructurePulse(rt, full);
  }

  private armFlush(rt: DirRuntime): void {
    if (rt.flushTimer) return;
    const due = rt.batcher.nextDueAt();
    if (due == null) return;
    const wait = Math.max(30, due - Date.now());
    rt.flushTimer = setTimeout(() => {
      rt.flushTimer = null;
      const ready = rt.batcher.take(Date.now());
      if (rt.batcher.size) this.armFlush(rt);
      if (ready.length) {
        this.enqueuePaths(rt, ready);
        this.broadcast();
      }
    }, wait);
    if (typeof rt.flushTimer.unref === 'function') rt.flushTimer.unref();
  }

  /**
   * 结构脉冲：目录树可能变了（新子目录、删掉一个目录）。
   *
   * 为什么必须重新对账而不是只处理事件里的那个名字：
   *   - 一个目录被**拖进**监控范围时，里面已有的文件**不会**逐个产生事件
   *     （文件没动过，动的只是它爹）—— 只有补扫才看得见；
   *   - 一个目录被删掉时，它下面的 watcher 会变成一堆死句柄。
   */
  private scheduleStructurePulse(rt: DirRuntime, changed: string | null): void {
    if (changed == null) rt.pulseFull = true;
    else rt.pulseDirs.add(changed);
    if (rt.structureTimer) return;
    rt.structureTimer = setTimeout(() => {
      rt.structureTimer = null;
      if (this.stopped || rt.removed || !rt.cfg.enabled) return;
      const full = rt.pulseFull;
      const dirs = [...rt.pulseDirs];
      rt.pulseFull = false;
      rt.pulseDirs.clear();
      void this.structurePulse(rt, full ? null : dirs);
    }, STRUCTURE_MS);
    if (typeof rt.structureTimer.unref === 'function') rt.structureTimer.unref();
  }

  /**
   * @param dirs `null` = 事件没带名字，只能整树对账；否则只检查事件点名的那些路径。
   *
   * 为什么不再每次整树走（2026-12-06）：写封面、歌词、`.part` 的程序往往几百毫秒一次，
   * 每来一次就把整棵树 `readdir` 一遍，在 HDD 上等于「目录数 × 寻道」的永久负载。
   * 而这类文件根本不影响结构。现在只 `stat` 事件点名的那个路径：
   * 是目录 → 补挂 watcher + 补扫这一子树；目录没了 → 收掉它和它下面的句柄；
   * 是普通文件 → 什么都不做。
   */
  private async structurePulse(rt: DirRuntime, dirs: string[] | null): Promise<void> {
    if (dirs) {
      let touched = false;
      for (const target of dirs) {
        if (!this.withinRoot(rt, target)) continue;
        let st: fs.Stats | null = null;
        try {
          st = await fsp.stat(target);
        } catch {
          st = null;
        }
        if (st?.isDirectory()) {
          // 新子目录（含「整个文件夹被拖进来」）：它里面的旧文件不会有事件，只能补扫
          let subtree: string[] = [target];
          try {
            const walked = await walkTree(target, { wantFiles: false });
            if (walked.dirs.length) subtree = walked.dirs;
          } catch {
            /* 刚建就被删：按单目录处理 */
          }
          for (const d of subtree) {
            const key = this.pkey(d);
            if (rt.watchers.has(key)) continue;
            if (rt.watchers.size >= MAX_WATCH_DIRS) break;
            this.addWatcher(rt, d);
            rt.knownDirs.add(key);
          }
          this.enqueueScan(rt, target);
          touched = true;
        } else if (!st) {
          // 目录/文件没了：只有本来挂着 watcher 的才值得广播
          if (this.dropWatchersUnder(rt, target)) touched = true;
        }
        // 普通文件（.jpg / .cue / .srt）：结构没变，什么也不做
      }
      if (touched) this.broadcast();
      return;
    }

    let scanned: string[] = [];
    try {
      scanned = (await walkTree(rt.cfg.path, { wantFiles: false })).dirs;
    } catch {
      void this.checkRoot(rt);
      return;
    }
    const before = rt.knownDirs;
    const fresh = scanned.filter((d) => !before.has(this.pkey(d)));
    this.syncWatchers(rt, scanned);
    // 新出现的子目录里可能有「刚被拖进来」的文件：补扫这几个子树
    for (const d of fresh.slice(0, 32)) this.enqueueScan(rt, d);
    if (fresh.length > 32) this.enqueueScan(rt, rt.cfg.path);
    this.broadcast();
  }

  /** 这个路径在监控根之内吗（事件可能来自已经被拔掉的盘 / 别的卷） */
  private withinRoot(rt: DirRuntime, p: string): boolean {
    const root = this.pkey(rt.cfg.path);
    const key = this.pkey(p);
    return key === root || key.startsWith(root + '/');
  }

  /** 收掉某个目录及其所有子目录的 watcher。返回「有没有真的收掉东西」 */
  private dropWatchersUnder(rt: DirRuntime, dir: string): boolean {
    const key = this.pkey(dir);
    const prefix = key + '/';
    let dropped = false;
    for (const [k, w] of [...rt.watchers]) {
      if (k !== key && !k.startsWith(prefix)) continue;
      try {
        w.close();
      } catch {
        /* 已经死掉的句柄 */
      }
      rt.watchers.delete(k);
      rt.knownDirs.delete(k);
      dropped = true;
    }
    return dropped;
  }

  /* ---- 内部：队列 ---- */

  private enqueuePaths(rt: DirRuntime, paths: string[]): void {
    const seen = new Set<string>();
    const fresh: string[] = [];
    for (const p of paths) {
      const key = this.pkey(p);
      if (seen.has(key)) continue;
      seen.add(key);
      fresh.push(p);
    }
    if (!fresh.length) return;
    // 已经有一批在排队就并进去，别为每个文件单开一个任务
    const last = rt.jobs[rt.jobs.length - 1];
    if (last && last.kind === 'paths') last.paths.push(...fresh);
    else rt.jobs.push({ kind: 'paths', paths: fresh });
    this.pump();
  }

  private enqueueScan(rt: DirRuntime, root: string): void {
    const key = this.pkey(root);
    // 同一棵树已经有一轮在排队、或正在跑：都不再排。连点「立即扫描」只该扫一次
    if (rt.scanRoot === key) return;
    if (rt.jobs.some((j) => j.kind === 'scan' && this.pkey(j.root) === key)) return;
    rt.jobs.push({ kind: 'scan', root });
    this.pump();
  }

  /** 每个目录串行（同一目录不许两轮扫描打架），目录之间最多 `PARALLEL_DIRS` 个同时跑 */
  private pump(): void {
    if (this.stopped) return;
    for (const rt of this.dirs.values()) {
      if (this.active >= PARALLEL_DIRS) return;
      if (rt.busy || rt.removed || !rt.jobs.length) continue;
      rt.busy = true;
      this.active++;
      void this.runJobs(rt)
        .catch((err) => this.noteError(rt, `任务异常：${err?.message ?? err}`))
        .finally(() => {
          rt.busy = false;
          this.active = Math.max(0, this.active - 1);
          this.broadcast();
          this.pump();
        });
    }
  }

  private async runJobs(rt: DirRuntime): Promise<void> {
    while (!this.stopped && !rt.removed && rt.jobs.length) {
      const job = rt.jobs.shift()!;
      if (job.kind === 'scan') await this.runScan(rt, job.root);
      else await this.runPaths(rt, job.paths);
    }
  }

  /**
   * 全量 / 补偿扫描。
   *
   * 性能的关键在 `registered`：先把库里所有有路径的记录一次性读出来，
   * 扫到一个已经在库里的文件就**连哈希都不算**直接跳过。稳态下的一次全量扫描
   * 因此只是「readdir + 一次 SQL」，不会把所有无损文件重新读一遍。
   */
  private async runScan(rt: DirRuntime, root: string): Promise<void> {
    if (!rt.cfg.enabled) return;
    if (!(await this.checkRoot(rt))) return;
    rt.scanning = true;
    rt.scanRoot = this.pkey(root);
    this.broadcast();
    const startedAt = Date.now();
    // 只统计**这一轮**新增了多少：`rt.added` 是累计值，日志里说累计会越看越糊涂
    const addedBefore = rt.added;
    try {
      const walked = await walkTree(root, { limit: MAX_SCAN_FILES });
      /**
       * 只有**整棵树**的扫描才顺手对账 watcher。
       * 子目录扫描（新建目录后补扫）拿到的 dirs 只是那棵子树，
       * 用它去 replace 全局的 watcher 集合会把树里其它目录的句柄全关掉。
       */
      if (this.pkey(root) === this.pkey(rt.cfg.path)) {
        this.syncWatchers(rt, walked.dirs.length ? walked.dirs : [root]);
      }
      const registered = registeredPaths(this.deps.ctx.db);
      let processed = 0;
      for (const file of walked.files) {
        if (this.stopped || rt.removed) break;
        if (!rt.cfg.enabled) break;
        const key = this.pkey(file);
        if (registered.has(key)) {
          rt.skipped++;
          continue;
        }
        await this.importOne(rt, file);
        processed++;
        // 扫描期间也要让界面动起来，但不能每个文件推一次
        if (processed % 25 === 0) this.broadcast();
      }
      if (walked.truncated) this.noteError(rt, `目录里的音频超过 ${MAX_SCAN_FILES} 个，本次只处理了一部分`);
      rt.lastScanAt = Date.now();
      this.rebuildDuplicates(rt);
      this.log(
        rt,
        `扫描完成：${root}，用时 ${((Date.now() - startedAt) / 1000).toFixed(1)}s，` +
          `音频 ${walked.files.length} 个，新登记 ${rt.added - addedBefore}`
      );
    } catch (err: any) {
      this.noteError(rt, `扫描失败：${err?.message ?? err}`);
    } finally {
      rt.scanning = false;
      rt.scanRoot = null;
      this.broadcast();
    }
  }

  private async runPaths(rt: DirRuntime, paths: string[]): Promise<void> {
    if (!rt.cfg.enabled) return;
    if (!(await this.checkRoot(rt))) return;
    for (const p of paths) {
      if (this.stopped || rt.removed) break;
      if (!rt.cfg.enabled) break;
      await this.importOne(rt, p);
    }
    this.broadcast();
  }

  /* ---- 内部：一个文件怎么进库 ---- */

  /**
   * 一个文件的完整判定。四条出路：
   *   - 库里没有这个哈希 → 新登记一件作品
   *   - 有，但**同一个路径** → 这就是它自己，跳过（扫描会反复看到它）
   *   - 有，路径不同、而**原文件已经不在了** → 这是移动/改名：把那条记录的路径改过去，
   *     不新建作品（需求 2.4 明确不许把改名当成新作品）
   *   - 有，路径不同、两个文件都在 → 字节相同的另一份。按用户口径「先登记再提醒」
   */
  private async importOne(rt: DirRuntime, abs: string): Promise<ImportOutcome> {
    const key = this.pkey(abs);
    if (rt.inflight.has(key)) return 'skipped';
    rt.inflight.add(key);
    try {
      const stable = await this.waitStable(abs);
      if (stable === 'gone') {
        // 排上队之后又被删了：不是错，正常事件
        return 'skipped';
      }
      if (stable === 'timeout') {
        rt.failedCount++;
        this.noteError(rt, `文件长时间写不完，已放弃：${abs}`);
        return 'failed';
      }
      const hashStart = Date.now();
      const hash = await this.hashWithRetry(abs);
      if (!hash) {
        rt.failedCount++;
        this.noteError(rt, `读不到文件内容：${abs}`);
        return 'failed';
      }
      // 顺带量一下这块盘：慢盘会让后面的稳定性采样放宽一档
      this.noteReadSpeed(stable.size, Date.now() - hashStart);
      /**
       * 第二道闸：算哈希前后各留一份 stat。两次不一致说明「读的时候文件还在写」，
       * 这一份哈希作废、重新排队 —— 宁可晚几秒，也不要把半截文件的哈希写进库
       * （写进去之后这份档案就永远指着一段不完整的内容了）。
       */
      const after = await this.statOrNull(abs);
      if (!after || after.size !== stable.size || after.mtimeMs !== stable.mtimeMs) {
        /**
         * 读的这一刻文件还在变：这一份哈希作废，重新排队。
         * 但要有上限 —— 一个一直在追加的东西（边录边写的临时文件）会让我们
         * 把一个大文件反复读上几十遍。超过三次就记错误收手，交给下一轮扫描。
         */
        const tries = (rt.retries.get(key) ?? 0) + 1;
        if (tries > 3) {
          rt.retries.delete(key);
          rt.failedCount++;
          this.noteError(rt, `文件一直在变化，已放弃本次登记：${abs}`);
          return 'failed';
        }
        rt.retries.set(key, tries);
        rt.batcher.push(abs, Date.now());
        this.armFlush(rt);
        return 'skipped';
      }
      rt.retries.delete(key);

      const hit = this.findByHash(hash);
      if (!hit) return await this.importFresh(rt, abs, hash);
      if (this.pkey(hit.filePath) === key) return 'skipped';
      // 原文件不在了 = 这是移动，优先按移动处理，不受「不再提醒」影响
      if (!(await this.exists(hit.filePath))) return await this.relocate(rt, hit, abs, hash);
      /**
       * 用户已经表过态的重复（忽略键）。两种来历都要在这里挡掉：
       *   - 「保留并不再提醒」：文件本来就在库里，正常也该走到上面 samePath 分支；
       *   - 「仅删登记」：那条登记被归档了，**必须挡住重新登记** ——
       *     否则下一轮扫描又会把它当成新文件登进来，再弹一次同样的提醒，永远循环。
       */
      if (isDupIgnored(rt.cfg, dupKeyFor(hash, abs, { foldCase: this.fold }))) return 'skipped';
      return await this.registerDuplicate(rt, abs, hash, hit);
    } catch (err: any) {
      rt.failedCount++;
      this.noteError(rt, `处理失败：${abs} — ${err?.message ?? err}`);
      return 'failed';
    } finally {
      rt.inflight.delete(key);
    }
  }

  /**
   * 真·新文件：先看是不是「同名不同格式」的另一份编码，不是才建新作品。
   *
   * 哈希判重在上面已经做过，这里判的是「字节不同、但是同一份录音」（flac 与 mp3
   * 必然哈希不同）。判据只有「同目录 + 去扩展名的文件名」，见 `shared/audiomerge.js`。
   */
  private async importFresh(rt: DirRuntime, abs: string, hash: string | null): Promise<ImportOutcome> {
    let attached;
    try {
      attached = attachQualityFile(this.deps.ctx, abs, {
        hash,
        globalPolicy: this.deps.cfg.get().audioImport?.policy ?? 'all',
      });
    } catch (err: any) {
      // 合并失败不能让文件凭空消失：退回普通导入，至少它还在库里
      rt.failedCount++;
      this.noteError(rt, `合并音质失败：${abs} — ${err?.message ?? err}`);
      attached = { outcome: 'created' as const };
    }

    if (attached.outcome === 'variant' || attached.outcome === 'promoted') {
      rt.added++;
      if (attached.trackId) this.deps.syncJson(attached.trackId);
      const what = attached.outcome === 'promoted' ? '升为主音质' : '记作同版音质';
      this.log(rt, `${what}：${attached.title ?? ''} ← ${abs}`);
      return 'added';
    }
    if (attached.outcome === 'skipped') {
      rt.skipped++;
      /**
       * 「已有更高音质」在每轮扫描里都会再判一次（这是**故意**的：高音质那份被删掉时，
       * 这一份要能立刻补上）。所以只在本次进程内记一次日志，别让 30 分钟的周期扫描
       * 把它刷成刷屏。
       */
      if (attached.reason === 'lower' && !this.skippedLower.has(this.pkey(abs))) {
        this.skippedLower.add(this.pkey(abs));
        this.log(rt, `已有更高音质，未登记：${abs}`);
      }
      return 'skipped';
    }

    const res = await importDroppedAudio(this.deps.ctx, { paths: [abs], mode: 'tracks', matchByPathOnly: true });
    if (res.tracks.length) {
      rt.added++;
      for (const t of res.tracks) this.deps.syncJson(t.id);
      this.log(rt, `登记新作品：${res.tracks[0].title} ← ${abs}`);
      return 'added';
    }
    if (res.failed) {
      rt.failedCount++;
      this.noteError(rt, `登记失败：${abs}`);
      return 'failed';
    }
    // 走到这儿多半是同一路径刚好被另一路抢先登记了：不是错误
    rt.skipped++;
    return 'skipped';
  }

  /** 文件挪了位置：只改路径，不新建作品。哈希照旧写回去（内容没变） */
  private async relocate(rt: DirRuntime, hit: HashHit, abs: string, hash: string): Promise<ImportOutcome> {
    try {
      if (hit.recordingId) {
        saveRecording(this.deps.ctx, {
          trackId: hit.trackId,
          id: hit.recordingId,
          filePath: abs,
          fileHash: hash,
        });
      } else {
        /**
         * 极老的记录只有 `track.file_path`、没有录音行。给它补一条录音，
         * 而不是新建一件作品 —— 同一份内容不该变成两个作品。
         */
        saveRecording(this.deps.ctx, {
          trackId: hit.trackId,
          ...probePatch(abs, hash),
        });
      }
      rt.moved++;
      this.deps.syncJson(hit.trackId);
      this.log(rt, `文件移动：${hit.filePath} → ${abs}`);
      return 'moved';
    } catch (err: any) {
      rt.failedCount++;
      this.noteError(rt, `更新文件位置失败：${abs} — ${err?.message ?? err}`);
      return 'failed';
    }
  }

  /**
   * 字节相同的另一份：按用户口径**先登记**，再在「重复」清单里提醒。
   *
   * 为什么不在这里拦下来：用户明确选了这一条 —— 他可能就是想留两份
   * （不同目录、不同用途），也可能看到提醒后选「仅删登记」。先登记让他有得选，
   * 不登记就只剩「删文件」一条路了。
   */
  private async registerDuplicate(rt: DirRuntime, abs: string, hash: string, hit: HashHit): Promise<ImportOutcome> {
    const res = await importDroppedAudio(this.deps.ctx, { paths: [abs], mode: 'tracks', matchByPathOnly: true });
    const track = res.tracks[0];
    if (!track) {
      rt.failedCount++;
      this.noteError(rt, `重复文件登记失败：${abs}`);
      return 'failed';
    }
    rt.added++;
    this.deps.syncJson(track.id);
    const key = dupKeyFor(hash, abs, { foldCase: this.fold });
    if (!isDupIgnored(rt.cfg, key) && key) {
      this.dups.set(key, {
        key,
        dirId: rt.id,
        path: abs,
        hash,
        at: Date.now(),
        trackId: track.id,
        trackTitle: track.title,
        existingTitle: hit.title,
        existingPath: hit.filePath,
      });
      this.log(rt, `发现重复文件：${abs}（与「${hit.title}」字节相同，已按新作品登记）`);
    }
    return 'dup';
  }

  /* ---- 内部：稳定性与哈希 ---- */

  /**
   * 等文件写完。
   *
   * 判据是「连续三次读到的字节数与修改时间完全一致」，不是「等 N 秒」——
   * 需求里点名不许只靠固定延迟。复制过程中的文件每步都在变长，采样对不上就一直等。
   * 到 `STABLE_TIMEOUT` 还没稳定就放弃并记错误，不无限重试。
   */
  private async waitStable(abs: string): Promise<{ size: number; mtimeMs: number } | 'gone' | 'timeout'> {
    /**
     * 采样计划要等看到文件大小才能定，所以 tracker 在第一次 stat 之后才建。
     * 间隔不再是 300ms 常数：小文件 120ms、大文件 300ms，慢盘再放宽（见 stabilityPlan）。
     */
    let tracker: StabilityTracker | null = null;
    while (!this.stopped) {
      let st: fs.Stats;
      try {
        st = await fsp.stat(abs);
      } catch {
        return 'gone';
      }
      if (!st.isFile()) return 'gone';
      if (!tracker) {
        tracker = new StabilityTracker(stabilityPlan({ sizeBytes: st.size, slowMedia: this.slowMedia() }));
      }
      const verdict = tracker.feed({ size: st.size, mtimeMs: st.mtimeMs });
      if (verdict === STABILITY.STABLE) return { size: st.size, mtimeMs: st.mtimeMs };
      if (verdict === STABILITY.TIMEOUT) return 'timeout';
      await sleep(tracker.intervalMs);
    }
    return 'gone';
  }

  /**
   * 记一次实测读速（哈希那一段的字节数 / 毫秒）。
   * 太短的样本不要：一次命中 page cache 的 0ms 读取会把均值拉到天上，
   * 于是「慢盘」永远判不出来。
   */
  private noteReadSpeed(bytes: number, ms: number): void {
    if (!bytes || ms < 30) return;
    const bps = (bytes * 1000) / ms;
    this.readBps = this.readBps ? this.readBps * 0.7 + bps * 0.3 : bps;
  }

  /** 这块盘算不算慢（多半是 HDD）。未知一律当正常，不要凭空放大等待 */
  private slowMedia(): boolean {
    return mediaClass(this.readBps) === 'slow';
  }

  /** 被别的程序占着读不了是常态（播放器、杀 soft、索引服务）。重试三次再认输 */
  private async hashWithRetry(abs: string): Promise<string | null> {
    for (let i = 0; i < 3; i++) {
      try {
        return await hashFile(abs);
      } catch {
        if (i < 2) await sleep(500);
      }
    }
    return null;
  }

  private async statOrNull(abs: string): Promise<fs.Stats | null> {
    try {
      return await fsp.stat(abs);
    } catch {
      return null;
    }
  }

  private async exists(abs: string): Promise<boolean> {
    try {
      await fsp.access(abs);
      return true;
    } catch {
      return false;
    }
  }

  /* ---- 内部：库查询 ---- */

  /**
   * 按内容哈希找库里那一条。
   *
   * 先查录音行（绝大多数情况），再查作品行（老数据只有 track.file_path）。
   * 都不带 `deleted_at` 的：归档掉的作品不该再挡住新文件。
   */
  private findByHash(hash: string): HashHit | null {
    const db = this.deps.ctx.db;
    const rec = db
      .prepare(
        `SELECT r.id AS recordingId, r.track_id AS trackId, t.title AS title, r.file_path AS filePath
           FROM recording r JOIN track t ON t.id = r.track_id
          WHERE r.deleted_at IS NULL AND t.deleted_at IS NULL
            AND r.file_hash = ? AND r.file_path IS NOT NULL AND r.file_path <> ''
          LIMIT 1`
      )
      .get(hash) as HashHit | undefined;
    if (rec?.filePath) return rec;
    const track = db
      .prepare(
        `SELECT NULL AS recordingId, id AS trackId, title AS title, file_path AS filePath
           FROM track
          WHERE deleted_at IS NULL AND file_hash = ? AND file_path IS NOT NULL AND file_path <> ''
          LIMIT 1`
      )
      .get(hash) as HashHit | undefined;
    return track?.filePath ? track : null;
  }

  /* ---- 内部：定时器 ---- */

  /**
   * 定期全量补偿扫描。
   *
   * 为什么「事件已经够用了还要定期扫」：文件系统事件本身不可靠 ——
   * 网络盘、WSL 挂载、休眠唤醒后漏事件都是常态。定期扫是兜底，
   * 也是这个功能「刷新间隔」那个字段真正控制的东西。
   */
  private armScanTimer(rt: DirRuntime): void {
    this.clearScanTimer(rt);
    if (this.stopped || rt.removed || !rt.cfg.enabled) return;
    const every = intervalMs(rt.cfg.intervalMin);
    rt.scanTimer = setInterval(() => {
      if (!rt.cfg.enabled || rt.removed) return;
      this.enqueueScan(rt, rt.cfg.path);
    }, every);
    if (typeof rt.scanTimer.unref === 'function') rt.scanTimer.unref();
  }

  private clearScanTimer(rt: DirRuntime): void {
    if (rt.scanTimer) clearInterval(rt.scanTimer);
    rt.scanTimer = null;
  }

  private clearTimers(rt: DirRuntime): void {
    this.clearScanTimer(rt);
    if (rt.flushTimer) clearTimeout(rt.flushTimer);
    rt.flushTimer = null;
    if (rt.structureTimer) clearTimeout(rt.structureTimer);
    rt.structureTimer = null;
  }

  private closeWatchers(rt: DirRuntime): void {
    for (const [, w] of rt.watchers) {
      try {
        w.close();
      } catch {
        /* 已经死掉的句柄 */
      }
    }
    rt.watchers.clear();
  }

  /**
   * 巡检：只处理「坏掉」的目录。盘插回来 / 权限修好 / 目录被重建时自动接上，
   * 不需要用户去点「恢复」。健康的目录一次 stat 都不做，成本可以忽略。
   */
  private async health(): Promise<void> {
    if (this.stopped) return;
    for (const rt of this.dirs.values()) {
      if (rt.removed || !rt.cfg.enabled) continue;
      /**
       * 每 10 秒对每个目录做一次 stat（异步，不挡事件循环）。
       * 这一步同时承担两件事：发现「目录没了」，以及发现「目录回来了」。
       * `exists` 只在结果与记录不同的时候才改 —— 否则每 10 秒广播一次没必要的快照。
       */
      let alive = true;
      try {
        alive = (await fsp.stat(rt.cfg.path)).isDirectory();
      } catch {
        alive = false;
      }
      const changed = alive !== rt.exists;
      rt.exists = alive;
      if (!alive) {
        if (changed) {
          this.closeWatchers(rt);
          this.noteError(rt, `目录不存在或无法访问：${rt.cfg.path}`);
        }
        continue;
      }
      if (!changed && rt.watchers.size && !rt.failed && !rt.denied) continue;
      const ok = await this.checkRoot(rt);
      if (ok) {
        this.log(rt, changed || !rt.watchers.size ? '目录恢复可访问，重新接入监控' : '目录可访问，重建监控');
        await this.watchTree(rt);
        this.armScanTimer(rt);
        if (changed) this.enqueueScan(rt, rt.cfg.path);
      }
      this.broadcast();
    }
  }

  /* ---- 内部：落盘 / 日志 / 广播 ---- */

  private persist(): void {
    this.persistList([...this.dirs.values()].map((rt) => rt.cfg));
  }

  /** 写一份「完整的目录清单」进 config.json。增删两种操作都先走这里再动运行时 */
  private persistList(dirs: MonitorDirConfig[]): void {
    const plain = dirs.map((d) => ({ ...d, ignoredDup: [...d.ignoredDup] }));
    const { dirs: clean } = normalizeMonitorConfig({ dirs: plain }, { foldCase: this.fold });
    this.deps.cfg.update({ monitor: { dirs: clean } });
  }

  private pkey(p: string): string {
    return monitorPathKey(p, { foldCase: this.fold });
  }

  private noteError(rt: DirRuntime | null, msg: string): void {
    if (rt) rt.lastError = msg;
    this.log(rt, msg);
    this.broadcast();
  }

  /**
   * 日志。文件名固定 `logs/monitor.log`，超过 2MB 轮转一次（只留一份 `.1`）。
   *
   * 为什么固定名字而不是按时间戳一个文件：界面上那个按钮是「打开日志所在目录」，
   * 用户进去应该一眼看到 monitor.log，而不是在一堆时间戳里挑。
   */
  private log(rt: DirRuntime | null, msg: string): void {
    const line = `[${new Date().toISOString()}] ${rt ? rt.cfg.path : '-'} | ${msg}\n`;
    try {
      fs.mkdirSync(path.dirname(this.logFile), { recursive: true });
      try {
        const st = fs.statSync(this.logFile);
        if (st.size > LOG_MAX_BYTES) fs.renameSync(this.logFile, `${this.logFile}.1`);
      } catch {
        /* 文件还不存在 */
      }
      fs.appendFileSync(this.logFile, line, 'utf8');
    } catch {
      /* 日志写不进去不该影响监控本身 */
    }
    if (process.env.MA_MONITOR_DEBUG) console.log(`[monitor] ${line.trim()}`);
  }

  private broadcast(): void {
    if (this.broadcastTimer) return;
    this.broadcastTimer = setTimeout(() => {
      this.broadcastTimer = null;
      if (this.stopped) return;
      try {
        this.deps.broadcast(this.snapshot());
      } catch (err) {
        console.error('[monitor] 广播失败', err);
      }
    }, BROADCAST_MS);
    if (typeof this.broadcastTimer.unref === 'function') this.broadcastTimer.unref();
  }
}
