/**
 * monitor.js — 「监控指定路径的文件变化」里那些**能单测的部分**。
 *
 * 为什么拆出这一份：主进程那套服务要碰 fs、定时器、数据库，`node --test` 跑不了
 * （主进程是 TS，测试只认得 `src/shared/*.js`）。但真正容易写错的判断全在这里：
 * 配置怎么归一、路径怎么算「同一个」、间隔怎么夹、状态该是什么颜色、
 * 一堆重复事件怎么合并、文件写到一半怎么认。把它们做成不碰 IO 的纯函数，
 * 主进程只负责喂数据、按结论干活。
 *
 * 这里没有 `electron`、没有 `fs`、没有 `path` —— 路径比较只用字符串规则，
 * 就是为了能不启动 Electron 也能测（和 `audiodrop.js` 同一个理由）。
 */

/* ---------------- 状态 ---------------- */

/**
 * 每个监控目录的状态。前三个是「正常/在等」，后三个是「出事了」。
 *
 * 为什么 `waiting` 和 `scanning` 单独算：它们和 `paused` 一样是橙的，
 * 但含义完全不同 —— 一个是「用户按了暂停」，一个是「马上/正在扫」。
 * 合成一个状态就没法在界面上说清楚「它到底在不在干活」。
 */
export const MONITOR_STATUS = Object.freeze({
  WATCHING: 'watching',
  PAUSED: 'paused',
  WAITING: 'waiting',
  SCANNING: 'scanning',
  MISSING: 'missing',
  DENIED: 'denied',
  FAILED: 'failed',
});

const STATUS_SET = new Set(Object.values(MONITOR_STATUS));

/**
 * 状态 → 语义色。绿 / 橙 / 红三档，对应 tokens.css 的
 * `--accent` / `--warn` / `--danger`。
 *
 * 不认识的状态一律按橙处理：橙是「不确定、还在等」，比红（已失败）诚实 ——
 * 把未知状态画成红色会让用户以为监控坏了。
 */
const STATUS_TONE = {
  [MONITOR_STATUS.WATCHING]: 'ok',
  [MONITOR_STATUS.PAUSED]: 'warn',
  [MONITOR_STATUS.WAITING]: 'warn',
  [MONITOR_STATUS.SCANNING]: 'warn',
  [MONITOR_STATUS.MISSING]: 'bad',
  [MONITOR_STATUS.DENIED]: 'bad',
  [MONITOR_STATUS.FAILED]: 'bad',
};

/** @param {string} status @returns {'ok' | 'warn' | 'bad'} */
export function statusTone(status) {
  return STATUS_TONE[status] ?? 'warn';
}

/** 只收认识的状态，别的给个安全的默认值 */
export function normalizeStatus(status, dflt = MONITOR_STATUS.WAITING) {
  return STATUS_SET.has(status) ? status : dflt;
}

/* ---------------- 间隔 ---------------- */

/** 默认 30 分钟：多数人的音乐库一天也变不了几次，扫得勤纯属浪费 IO */
export const DEFAULT_INTERVAL_MIN = 30;
/** 下限 0.1 分钟（6 秒）—— 再密就等于轮询了，和「不做复杂定时调度」冲突 */
export const MIN_INTERVAL_MIN = 0.1;
/** 上限 36 小时：再长这次启动基本等于不扫，不如直接暂停 */
export const MAX_INTERVAL_MIN = 2160;

function toNumber(v) {
  if (typeof v === 'number') return v;
  if (typeof v !== 'string') return Number.NaN;
  // 中文用户会在小数点位置敲逗号；全角句点也见过
  return Number(v.trim().replace(/[，,]/g, '.').replace(/。/g, '.'));
}

/**
 * 间隔归一：保留一位小数，夹在上下限里。坏值退回默认值，不抛异常 ——
 * 配置文件是用户能手改的，一个 `"intervalMin": "abc"` 不该让整个监控系统起不来。
 */
export function clampIntervalMin(v, dflt = DEFAULT_INTERVAL_MIN) {
  const n = toNumber(v);
  if (!Number.isFinite(n) || n <= 0) return dflt;
  const clamped = Math.min(MAX_INTERVAL_MIN, Math.max(MIN_INTERVAL_MIN, n));
  // 1 位小数。先乘再除，避免 30.1 变成 30.099999999999998
  return Math.round(clamped * 10) / 10;
}

/**
 * 界面上那一格输入框 → 数字。空串 / 乱敲返回 null，让调用方保留原值。
 * 和 `clampIntervalMin` 分开：一个负责「能不能用」，一个负责「能不能接受」。
 */
export function parseIntervalMin(text) {
  const raw = String(text ?? '').trim();
  if (!raw) return null;
  const n = toNumber(raw);
  if (!Number.isFinite(n) || n <= 0) return null;
  return clampIntervalMin(n);
}

/** 显示用：永远一位小数，`30` → `30.0`，和输入框的提示一致 */
export function formatIntervalMin(min) {
  const n = toNumber(min);
  return Number.isFinite(n) && n > 0 ? n.toFixed(1) : DEFAULT_INTERVAL_MIN.toFixed(1);
}

/** 间隔 → 毫秒 */
export function intervalMs(min) {
  return Math.max(1000, Math.round(clampIntervalMin(min) * 60_000));
}

/* ---------------- 路径 ---------------- */

/**
 * 用来判「是不是同一个目录 / 文件」。和 `audiodrop.pathKey` 同一套规则：
 * 统一正斜杠、压掉重复斜杠；Windows（大小写不敏感）由调用方把 foldCase 打开。
 *
 * 注意：**只判等，不转成另一种写法**。用户选的路径原样存、原样显示，
 * 这里算出来的键只在内存里当 Map 的键用 —— 别拿它去开文件。
 */
export function monitorPathKey(p, { foldCase = false } = {}) {
  let s = String(p ?? '').trim().replace(/\\/g, '/');
  s = s.replace(/\/{2,}/g, '/');
  // 末尾斜杠：`K:/Music` 和 `K:/Music/` 是同一个目录
  if (s.length > 1 && s.endsWith('/')) s = s.replace(/\/+$/, '');
  if (foldCase) s = s.toLowerCase();
  return s;
}

/**
 * 平台是否大小写不敏感。主进程把 `process.platform` 传进来，
 * shared 自己不读 —— 单测要能伪造。
 *
 * 只认 Windows，和 `audiodrop.foldCase()` 完全同一口径。
 * macOS 默认的 APFS 也是不区分大小写的，但它**可以是**区分大小写的卷，
 * 折了就会把两个真不同的目录当成一个；宁可在常见卷上少合并一次
 * （后果仅仅是多一个 watcher，第二次导入会被路径判重挡掉），
 * 也不要在区分大小写的卷上把两个目录合成一个。
 */
export function foldCaseFor(platform) {
  return platform === 'win32';
}

/** 稳定的 32 位 FNV-1a。只用来从路径派生一个短 id，不做安全用途 */
function fnv1a(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) {
    h ^= str.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/**
 * 没有 id 时从路径派生一个。为什么不用随机数：配置文件被人复制到另一台机器后，
 * 同一条目录应该还是同一个 id，否则界面上的「上次扫描时间」之类缓存会全部错位。
 */
export function dirIdFor(p, { foldCase = false } = {}) {
  return `d${fnv1a(monitorPathKey(p, { foldCase }))}`;
}

/* ---------------- 配置归一 ---------------- */

function isPlainObject(v) {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/**
 * 一条目录配置。坏字段逐个退回默认值，整条不合法才丢掉（返回 null）。
 *
 * 必须保留的语义：
 *   - `path` 原样保留。用户选的是 `K:\Music\`，就存 `K:\Music\`；
 *     规范化只发生在内存里的比较键上，不写回文件，也不改用户的选择。
 *   - `enabled` 缺省为 true：老配置里没有这一项时应该照常监控。
 *   - `scanOnStart` 缺省为 true（需求里「默认勾选启动时刷新」）。
 */
export function normalizeMonitorDir(raw, { foldCase = false } = {}) {
  if (!isPlainObject(raw)) return null;
  const p = typeof raw.path === 'string' ? raw.path.trim() : '';
  if (!p) return null;
  const id = typeof raw.id === 'string' && raw.id.trim() ? raw.id.trim() : dirIdFor(p, { foldCase });
  const ignored = Array.isArray(raw.ignoredDup)
    ? [...new Set(raw.ignoredDup.filter((k) => typeof k === 'string' && k.trim()).map((k) => k.trim()))]
    : [];
  return {
    id,
    path: p,
    enabled: typeof raw.enabled === 'boolean' ? raw.enabled : true,
    intervalMin: clampIntervalMin(raw.intervalMin),
    scanOnStart: typeof raw.scanOnStart === 'boolean' ? raw.scanOnStart : true,
    ignoredDup: ignored,
  };
}

/**
 * 整段 `monitor`。同一个路径只留第一条 —— 重复建两个监控实例是最容易出的 bug
 * （两个 watcher 抢同一个目录，同一份文件会被 import 两次）。
 * 丢掉的条数通过 `dropped` 报出去，主进程会记一条日志。
 */
export function normalizeMonitorConfig(raw, { foldCase = false } = {}) {
  const dirs = [];
  const seen = new Set();
  let dropped = 0;
  const list = Array.isArray(raw?.dirs) ? raw.dirs : Array.isArray(raw) ? raw : [];
  for (const item of list) {
    const dir = normalizeMonitorDir(item, { foldCase });
    if (!dir) {
      dropped++;
      continue;
    }
    const key = monitorPathKey(dir.path, { foldCase });
    if (seen.has(key)) {
      dropped++;
      continue;
    }
    seen.add(key);
    dirs.push(dir);
  }
  return { dirs, dropped };
}

/** 按路径找一条配置（判重、检查「是不是已经加过」） */
export function findDirByPath(dirs, p, { foldCase = false } = {}) {
  const key = monitorPathKey(p, { foldCase });
  return (dirs ?? []).find((d) => monitorPathKey(d.path, { foldCase }) === key) ?? null;
}

/* ---------------- 重复文件的「不再提醒」 ---------------- */

/**
 * 忽略键 = 哈希 + 路径。为什么不只用哈希：同一份字节复制到两个地方，
 * 用户可能只认下其中一个。只按哈希记，会把两个一起静默掉。
 */
export function dupKeyFor(hash, p, { foldCase = false } = {}) {
  const h = String(hash ?? '').trim();
  if (!h) return '';
  return `${h}|${monitorPathKey(p, { foldCase })}`;
}

export function isDupIgnored(dir, key) {
  return Array.isArray(dir?.ignoredDup) && dir.ignoredDup.includes(key);
}

/** 追加忽略键（返回新数组，不改原对象） */
export function withIgnoredDup(dir, key) {
  const cur = Array.isArray(dir?.ignoredDup) ? dir.ignoredDup : [];
  if (!key || cur.includes(key)) return cur;
  return [...cur, key];
}

/* ---------------- 事件防抖 ---------------- */

/**
 * 把短时间内的重复事件合并成「这条路径要重扫一次」。
 *
 * 需求里那句「只有短时间内由单个路径引入的，才进行合并」是这条的分界：
 * **按路径各自计时**，不是把整批事件揉成一次导入。所以 take() 交出去的是一组路径，
 * 每个路径仍然各自走「稳定性检查 → 哈希 → 登记」，一条候选文件对应一份档案。
 *
 * 两个窗口：
 *   - quietMs：这条路径安静这么久就认为这一次操作结束了（复制一个大文件会一直刷事件，
 *     每来一次就把计时往后推，所以它天然会等到「不再有新事件」）。
 *   - maxWaitMs：兜底。有的程序会以固定节奏持续写同一个文件（比如边下边写的播放器），
 *     光看 quiet 会永远等不到。到点强制处理，让稳定性检查去判能不能用。
 *
 * 时间由调用方传进来（`at` / `now`），类里没有定时器 —— 单测能直接摆时间轴。
 */
export class EventBatcher {
  constructor({ quietMs = 400, maxWaitMs = 2000 } = {}) {
    this.quietMs = Math.max(0, quietMs);
    this.maxWaitMs = Math.max(this.quietMs, maxWaitMs);
    /** @type {Map<string, { firstAt: number, lastAt: number }>} */
    this.map = new Map();
  }

  get size() {
    return this.map.size;
  }

  has(key) {
    return this.map.has(key);
  }

  /** 记一次事件。同一个 key 再来一次只是把「最后响动」往后推 */
  push(key, at = Date.now()) {
    if (!key) return this;
    const cur = this.map.get(key);
    if (cur) cur.lastAt = Math.max(cur.lastAt, at);
    else this.map.set(key, { firstAt: at, lastAt: at });
    return this;
  }

  /** 这条路径现在能不能处理 */
  isReady(key, now = Date.now()) {
    const cur = this.map.get(key);
    if (!cur) return false;
    return now - cur.lastAt >= this.quietMs || now - cur.firstAt >= this.maxWaitMs;
  }

  /**
   * 取出所有到点的路径并删掉；没到点的留在表里。
   * 返回的是路径键（有序，先来的在前），调用方自己去重、去排队。
   */
  take(now = Date.now()) {
    const out = [];
    for (const [key, cur] of this.map) {
      if (now - cur.lastAt >= this.quietMs || now - cur.firstAt >= this.maxWaitMs) {
        out.push(key);
        this.map.delete(key);
      }
    }
    return out;
  }

  /** 下一次该在什么时候醒来；表空时返回 null（调用方据此关掉定时器，别空转） */
  nextDueAt() {
    let at = null;
    for (const cur of this.map.values()) {
      const due = Math.min(cur.lastAt + this.quietMs, cur.firstAt + this.maxWaitMs);
      if (at == null || due < at) at = due;
    }
    return at;
  }

  clear() {
    this.map.clear();
  }
}

/* ---------------- 文件写完了没有 ---------------- */

export const STABILITY = Object.freeze({
  START: 'start',
  WAITING: 'waiting',
  STABLE: 'stable',
  CHANGED: 'changed',
  TIMEOUT: 'timeout',
});

/**
 * 判断「这个文件写完了没有」。
 *
 * 为什么不只是 sleep 一下：需求里明确说了不能只靠固定延迟。这里的判据是
 * **连续 N 次读到的字节数与修改时间完全一致**，且这一串采样跨过 `intervalMs * (n-1)` 的时长。
 * 复制过程中的文件每一步都在变长，采样对不上，就会一直等到它不再变。
 *
 * 已知的边界：程序暂停写入（比如下载卡住）时，字节数稳定也会被判成写完。
 * 这一层挡不住，所以主进程还有第二道闸：**算哈希前后各 stat 一次**，
 * 两次不一致就丢掉这次哈希重新排队（见 main/monitor.ts）。两道一起才保证
 * 「登记进库的那份字节」确实是完整读到的。
 */
export class StabilityTracker {
  constructor({ samples = 3, intervalMs = 300, timeoutMs = 15_000 } = {}) {
    this.samples = Math.max(2, samples);
    this.intervalMs = Math.max(0, intervalMs);
    this.timeoutMs = Math.max(this.intervalMs * (this.samples - 1), timeoutMs);
    /**
     * `originAt` 是「第一次看到这个文件」的时间，`firstAt` 是「当前这一轮稳定窗口」的起点。
     * 必须分开：超时要按第一次看的时间算。只按 `firstAt` 算的话，
     * 一个每 300ms 追加一次的文件会把窗口一直重置，永远摸不到超时 ——
     * 那正是需求里说的「无限重试」。
     */
    this.originAt = null;
    this.firstAt = null;
    this.lastAt = null;
    this.lastSize = null;
    this.lastMtime = null;
    this.count = 0;
  }

  get elapsed() {
    return this.originAt == null ? 0 : this.lastAt - this.originAt;
  }

  /**
   * 喂一次 stat 结果，换一个结论。
   * @param {{ size: number, mtimeMs: number, at?: number }} s
   */
  feed({ size, mtimeMs, at = Date.now() }) {
    this.lastAt = at;
    if (this.originAt == null) {
      this.originAt = at;
      this.firstAt = at;
      this.lastSize = size;
      this.lastMtime = mtimeMs;
      this.count = 1;
      return STABILITY.START;
    }
    if (at - this.originAt >= this.timeoutMs) return STABILITY.TIMEOUT;
    if (size !== this.lastSize || mtimeMs !== this.lastMtime) {
      // 还在写：把窗口重置到「刚刚」，后面的采样重新数
      this.firstAt = at;
      this.lastSize = size;
      this.lastMtime = mtimeMs;
      this.count = 1;
      return STABILITY.CHANGED;
    }
    this.count++;
    const longEnough = at - this.firstAt >= this.intervalMs * (this.samples - 1);
    return this.count >= this.samples && longEnough ? STABILITY.STABLE : STABILITY.WAITING;
  }
}

/* ---------------- 自适应节流 ---------------- */

/**
 * 采样计划：这个文件该多久采一次、最多等多久。
 *
 * 为什么不能是常数（2026-12-06 实测）：
 *   - 固定「3 次 × 300ms」时，每个目录是**串行**等文件的，吞吐被钉在 1.5 文件/秒；
 *     SSD 上盘基本空闲，一个 2MB 的 mp3 也要干等 600ms —— 快盘的优势全被节流吃掉；
 *   - 反过来，80MB 的无损只给 600ms 又不够，复制到一半就可能被判「写完了」。
 *
 * 所以按体积给间隔：小文件缩短，大文件放宽；慢盘（多半是 HDD）再整体乘 2 ——
 * 那里瓶颈是寻道，采样密一点只会让磁头更抖。判据仍是「连续三次读数一致」，
 * 一条都没变（RULES §43 那条「不靠固定延迟」还在）。
 *
 * @param {{ sizeBytes?: number, slowMedia?: boolean }} opts
 * @returns {{ samples: number, intervalMs: number, timeoutMs: number }}
 */
export function stabilityPlan(opts = {}) {
  const o = opts && typeof opts === 'object' ? opts : {};
  const mb = Math.max(0, Number(o.sizeBytes) || 0) / 1048576;
  let intervalMs = mb < 4 ? 120 : mb < 32 ? 200 : 300;
  if (o.slowMedia) intervalMs = Math.min(400, Math.round(intervalMs * 2));
  // 超时按「最坏情况把这个文件读完要多久」估，至少 15s（复制小文件也会有卡顿），最多 120s
  const timeoutMs = Math.min(120_000, Math.max(15_000, Math.round(mb * (o.slowMedia ? 2000 : 800))));
  return { samples: 3, intervalMs, timeoutMs };
}

/**
 * 从实测读速度给盘分档（哈希吞吐，字节/秒）。
 *
 * 分档只用来调采样间隔，**不做任何功能判断** —— 判错最多是慢一点或采样密一点，
 * 不会漏文件、也不会把没写完的当成写完（那由「三次一致」负责）。
 */
export function mediaClass(bytesPerSec) {
  const mbps = (Number(bytesPerSec) || 0) / 1048576;
  if (!(mbps > 0)) return 'unknown';
  if (mbps < 80) return 'slow';
  if (mbps >= 250) return 'fast';
  return 'normal';
}

/* ---------------- 状态推导 ---------------- */

/**
 * 从「静默记录」推出对外状态。放在这里是为了让主进程和界面用同一套说法，
 * 不会出现主进程说 `scanning`、界面写 `正在监控` 这种对不上的情况。
 *
 * @param {{ enabled: boolean, exists: boolean, denied: boolean, failed: boolean, scanning: boolean, lastScanAt: number|null }} st
 */
export function deriveStatus(st) {
  if (st.denied) return MONITOR_STATUS.DENIED;
  if (!st.exists) return MONITOR_STATUS.MISSING;
  if (st.failed) return MONITOR_STATUS.FAILED;
  if (!st.enabled) return MONITOR_STATUS.PAUSED;
  if (st.scanning) return MONITOR_STATUS.SCANNING;
  if (st.lastScanAt == null) return MONITOR_STATUS.WAITING;
  return MONITOR_STATUS.WATCHING;
}
