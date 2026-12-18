/**
 * 音频文件引用的「可移植路径」。
 *
 * 为什么要它（2026-12-07）：
 *
 * `recording.file_path` 一直存本机绝对路径。换机器 / 换盘 / 重装之后，整个录音层
 * 的路径全废 —— 而 JSON 里又只有一条 `timeline.audioPath`，于是「录音层不进 JSON」
 * 这条老规矩把 SQLite 变成了录音的唯一真相，删库就把多版本丢光。
 *
 * 现在 JSON 里每个录音版本记一份引用，三种形态：
 *
 * | kind     | 存什么                | 什么时候用 |
 * |----------|-----------------------|-----------|
 * | `root`   | 媒体路径根 id + 相对路径   | 音频在用户配置的某个根目录下（最常见） |
 * | `inData` | 相对 `data/` 的路径    | 音频被「收录」进库（`data/audio/…`） |
 * | `abs`    | 绝对路径               | 哪个根都不在，只能本机用；界面标「仅本机」 |
 *
 * 关键点：**相对路径的基准是「根」而不是 JSON 文件**。音频散落在多个盘时，
 * 用户只要把每个根指一次，所有相对引用一起复活；指不到的，才逐个重绑。
 *
 * 这个模块是纯函数（不 import node:path），渲染层与单测都能直接用。
 */
import { monitorPathKey } from './monitor.js';

/** 引用对象：`{ kind, root?, rel?, path? }`，字段都尽量短，JSON 里一个版本一行 */
export function isFileRef(v) {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return false;
  if (v.kind === 'abs') return typeof v.path === 'string' && v.path.length > 0;
  if (v.kind === 'root') return typeof v.root === 'string' && v.root.length > 0 && typeof v.rel === 'string' && v.rel.length > 0;
  if (v.kind === 'inData') return typeof v.rel === 'string' && v.rel.length > 0;
  return false;
}

/**
 * 归一媒体路径根列表。坏条目丢掉而不是抛：这份配置来自手改的 config.json，
 * 一行写错不该让整个应用起不来。
 *
 * @returns {{ roots: { id: string, label: string, path: string }[], dropped: number }}
 */
export function normalizeLibraryRoots(raw, { foldCase = false } = {}) {
  /** @type {{ id: string, label: string, path: string }[]} */
  const roots = [];
  const seenPath = new Set();
  const seenId = new Set();
  let dropped = 0;
  for (const item of Array.isArray(raw) ? raw : []) {
    const id = String(item?.id ?? '').trim();
    // 存下来的 path 保留用户写的**大小写**（Windows 上 `C:/Users/...` 被折成小写很难认）；
    // 判重才用折叠后的键。两件事不能共用同一个字符串。
    const p = monitorPathKey(item?.path, { foldCase: false });
    const key = monitorPathKey(item?.path, { foldCase });
    if (!id || !p || !key || seenId.has(id) || seenPath.has(key)) {
      dropped += 1;
      continue;
    }
    seenId.add(id);
    seenPath.add(key);
    roots.push({ id, label: String(item?.label ?? ''), path: p });
  }
  return { roots, dropped };
}

/** 去掉末尾斜杠后的根路径（monitorPathKey 已经做了归一与折叠大小写） */
function rootPathOf(root, foldCase) {
  return monitorPathKey(root?.path, { foldCase });
}

/** `p` 是否在目录 `base` 之下（含相等） */
function isUnder(p, base) {
  if (!p || !base) return false;
  if (p === base) return true;
  return p.startsWith(base.endsWith('/') ? base : base + '/');
}

/**
 * 把绝对路径描述成引用。**根匹配取最长前缀**：
 * 同时配了 `H:\Music` 与 `H:\Music\Cubase Projects` 时，后者更具体，应该赢。
 *
 * 顺序也是有意的：先看 `data/`（收录进库的最稳），再看根，最后才退绝对路径。
 */
export function fileRefOf(absPath, options = {}) {
  const {
    dataDir,
    roots = /** @type {any[]} */ ([]),
    foldCase = false,
  } = /** @type {{ dataDir?: string, roots?: any[], foldCase?: boolean }} */ (options);
  /**
   * `rawKey` 保留大小写，`p` 只用于**匹配**。
   *
   * 以前两件事共用同一个折叠后的字符串，于是写进 JSON 的相对路径全变成小写
   * （`gems company - 灰ト祈リ.flac`）。Windows 上还能找到，换到区分大小写的
   * 文件系统就指不到了 —— 而“可迁移”正是这个字段存在的唯一理由。
   * 折叠只该影响“是不是同一个”，不该影响“写下来是什么”。
   */
  const rawKey = monitorPathKey(absPath);
  const p = foldCase ? rawKey.toLowerCase() : rawKey;
  if (!p) return { kind: 'abs', path: String(absPath ?? '') };

  const d = monitorPathKey(dataDir, { foldCase });
  if (d && isUnder(p, d)) {
    const rel = rawKey.slice(d.length).replace(/^\//, '');
    if (rel) return { kind: 'inData', rel };
  }

  let best = null;
  for (const root of roots) {
    const rp = rootPathOf(root, foldCase);
    if (!rp || !isUnder(p, rp)) continue;
    if (!best || rp.length > best.rp.length) best = { root, rp };
  }
  if (best) {
    // 长度取自折叠后的根前缀，切片取原始字符串 —— `toLowerCase` 不改长度
    const rel = rawKey.slice(best.rp.length).replace(/^\//, '');
    if (rel) return { kind: 'root', root: best.root.id, rel };
  }

  return { kind: 'abs', path: monitorPathKey(absPath) };
}

/**
 * 把引用还原成绝对路径。
 *
 * 不检查文件是否存在 —— 那一步交给调用方（主进程要 fs.existsSync，渲染层只能显示）。
 * 返回 `reason` 用来解释「为什么指不到」，界面据此提示是「根没配置」还是「文件没了」。
 *
 * @returns {{ path: string | null, reason: 'ok' | 'root-missing' | 'bad-ref' }}
 */
export function resolveFileRef(ref, options = {}) {
  const {
    dataDir,
    roots = /** @type {any[]} */ ([]),
    foldCase = false,
  } = /** @type {{ dataDir?: string, roots?: any[], foldCase?: boolean }} */ (options);
  if (!isFileRef(ref)) return { path: null, reason: 'bad-ref' };
  if (ref.kind === 'abs') return { path: String(ref.path), reason: 'ok' };

  if (ref.kind === 'inData') {
    const d = monitorPathKey(dataDir, { foldCase });
    if (!d) return { path: null, reason: 'root-missing' };
    return { path: joinRef(d, ref.rel), reason: 'ok' };
  }

  const root = (roots ?? []).find((r) => r && r.id === ref.root);
  if (!root) return { path: null, reason: 'root-missing' };
  const rp = rootPathOf(root, foldCase);
  if (!rp) return { path: null, reason: 'root-missing' };
  return { path: joinRef(rp, ref.rel), reason: 'ok' };
}

/** 拼路径时保留正斜杠：JSON 里统一 `/`，Windows 也能吃（Node 的 fs 认正斜杠） */
function joinRef(base, rel) {
  const a = String(base).replace(/\/+$/, '');
  const b = String(rel).replace(/^\/+/, '').replace(/\\/g, '/');
  return `${a}/${b}`;
}

/** 两个引用是否指向同一个东西（忽略大小写差异由调用方先行归一） */
export function sameFileRef(a, b) {
  if (!isFileRef(a) || !isFileRef(b)) return false;
  if (a.kind !== b.kind) return false;
  if (a.kind === 'abs') return monitorPathKey(a.path) === monitorPathKey(b.path);
  if (a.kind === 'inData') return monitorPathKey(a.rel) === monitorPathKey(b.rel);
  return a.root === b.root && monitorPathKey(a.rel) === monitorPathKey(b.rel);
}
