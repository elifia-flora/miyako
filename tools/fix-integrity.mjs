#!/usr/bin/env node
/**
 * 检查 / 修复工作区的 **Low Mandatory Level**（低完整性标签）。
 *
 * ## 为什么需要这个工具
 *
 * DSH 的 `workspace-write` 沙箱会把工作区目录打上 Low 完整性标签，并给受限进程发一个
 * Low 令牌。Electron 32 能忍，Electron 44 / Chromium 152 的浏览器进程沙箱**不接受**这种
 * 目录 —— 表现是双击后窗口秒退、退出码 `0x80000003`（`STATUS_BREAKPOINT`），
 * `logs/boot.log` 一条都没有（崩在 JS 之前，看起来像「应用坏了」）。
 *
 * 更麻烦的是：**切回完全权限并不会把已经打上的 Low 标签去掉**。必须显式把
 * 根目录 / `node_modules/electron` / `out` 设回 Medium。这个脚本就是那三行 `icacls`
 * 的可重复执行版本：
 *
 *   node tools/fix-integrity.mjs            # 检查 + 需要时修复（人读的输出）
 *   node tools/fix-integrity.mjs --quiet    # 只在修复/失败时说话（启动器用）
 *   node tools/fix-integrity.mjs --path D:\some\dir
 *
 * 双击入口是 `tools/fix-integrity.cmd`。
 *
 * ## 设计上的两个约束
 *
 * 1. **幂等**：全都是 Medium 时只检查、不写 ACL，正常启动不会每次改权限。
 * 2. **失败要人话**：受限令牌下可能没有 `WRITE_DAC`，修复会失败；这时必须明确说
 *    「在 DSH 之外双击 fix-integrity.cmd」，而不是让 Electron 继续秒退。
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const DEFAULT_ROOT = path.resolve(HERE, '..');

/**
 * `icacls` 在中文 Windows 上按 OEM/ANSI 代码页输出。先按 UTF-8 解，出现替换字符
 * 再用 GBK 兜底 —— 否则「低强制级别」会变成乱码，`Low` 也匹配不上。
 */
function decode(buf) {
  if (!buf || buf.length === 0) return '';
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('\uFFFD')) return utf8;
  try {
    return new TextDecoder('gbk').decode(buf);
  } catch {
    return utf8;
  }
}

/**
 * 跑一次 `icacls` 并把输出收进临时文件，而不是走 stdout 管道。
 *
 * 为什么不用默认的 `stdio: 'pipe'`：DSH 的受限进程打不开命名管道，
 * `spawnSync(..., { stdio: 'pipe' })` 会直接 EPERM —— 而我们要修的
 * **正是** workspace-write 留下的标签，不能在最需要它的场景里失效。
 * 文件句柄（`stdio: [..., fd, fd]`）不受这条限制。
 */
function runIcacls(args) {
  let dir = '';
  try {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-icacls-'));
    const out = path.join(dir, 'out.txt');
    const fd = fs.openSync(out, 'w');
    let r;
    try {
      r = spawnSync('icacls', args, { windowsHide: true, stdio: ['ignore', fd, fd] });
    } finally {
      fs.closeSync(fd);
    }
    if (r.error) return { ok: false, status: -1, text: String(r.error) };
    let text = '';
    try {
      text = decode(fs.readFileSync(out));
    } catch {
      /* 输出文件没写成：下面按失败处理 */
    }
    return { ok: r.status === 0, status: r.status ?? -1, text };
  } catch (e) {
    return { ok: false, status: -1, text: String(e) };
  } finally {
    if (dir) {
      try {
        fs.rmSync(dir, { recursive: true, force: true });
      } catch {
        /* 临时目录清不掉也不影响结果 */
      }
    }
  }
}

/**
 * 读一个路径的完整性标签。
 * @returns {{ level: 'low'|'medium'|'other'|'missing'|'unknown'|'unsupported', line: string, error?: string }}
 */
export function readIntegrity(target) {
  if (process.platform !== 'win32') return { level: 'unsupported', line: '' };
  if (!fs.existsSync(target)) return { level: 'missing', line: '' };

  const r = runIcacls([target]);
  if (!r.ok) return { level: 'unknown', line: r.text.trim(), error: r.text.trim() };

  // 只认带 Mandatory 的那一行：普通 ACE 行里也可能出现 Low/Medium 之类的英文单词。
  const line =
    r.text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .find((l) => /Mandatory|强制|完整性标签/i.test(l)) ?? '';

  if (!line) return { level: 'unknown', line: '' };
  if (/\bLow\b|低/.test(line)) return { level: 'low', line };
  if (/\bMedium\b|中/.test(line)) return { level: 'medium', line };
  return { level: 'other', line };
}

/**
 * 把目录/文件设回 Medium。
 * - 目录用 `(OI)(CI)Medium`，新生成的文件继续继承；
 * - `recursive` 给 `out/` 这种**已经存在**的构建产物用（`/T`）；
 * - 文件直接 `Medium`（没有继承标志）。
 */
export function setIntegrity(target, { recursive = false, file = false } = {}) {
  if (process.platform !== 'win32') return { ok: true, text: '' };
  const level = file ? 'Medium' : '(OI)(CI)Medium';
  const args = [target, '/setintegritylevel', level];
  if (recursive) args.push('/T');
  return runIcacls(args);
}

function targetsFor(root) {
  return [
    { key: 'root', label: '仓库根目录', path: root, recursive: false, file: false, required: true },
    {
      key: 'electron',
      label: 'node_modules/electron',
      path: path.join(root, 'node_modules', 'electron'),
      recursive: false,
      file: false,
      required: false,
    },
    {
      key: 'exe',
      label: 'electron.exe',
      path: path.join(root, 'node_modules', 'electron', 'dist', 'electron.exe'),
      recursive: false,
      file: true,
      required: false,
    },
    {
      key: 'out',
      label: 'out',
      path: path.join(root, 'out'),
      recursive: true,
      file: false,
      required: false,
    },
  ];
}

/**
 * 缓存戳的位置：系统临时目录，按仓库根的哈希区分。
 * 放临时目录而不是仓库里，是因为它描述的是「这台机器的这次会话」，
 * 不该被 commit，也不该跟着仓库走（换台机器时 Medium 与否本来就不一样）。
 */
function stampPath(root) {
  let h = 0x811c9dc5;
  const s = path.resolve(root).toLowerCase();
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return path.join(os.tmpdir(), `ma-integrity-${(h >>> 0).toString(16)}.json`);
}

/** TTL：默认 10 分钟。`MA_INTEGRITY_TTL_MS=0` 或负数 = 不缓存（每次真查）。 */
function defaultCacheMs() {
  const raw = process.env.MA_INTEGRITY_TTL_MS;
  if (raw === undefined || raw === '') return 10 * 60_000;
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/** @returns {{ root: string, at: number } | null} */
function readStamp(root, cacheMs) {
  try {
    const p = stampPath(root);
    const raw = JSON.parse(fs.readFileSync(p, 'utf8'));
    if (!raw || path.resolve(String(raw.root ?? '')) !== path.resolve(root)) return null;
    const at = Number(raw.at);
    if (!Number.isFinite(at) || at > Date.now() + 60_000) return null;
    if (Date.now() - at > cacheMs) return null;
    return { root: String(raw.root), at };
  } catch {
    return null;
  }
}

function writeStamp(root) {
  try {
    fs.writeFileSync(stampPath(root), JSON.stringify({ root: path.resolve(root), at: Date.now() }), 'utf8');
  } catch {
    /* 写不了缓存不影响结论，下次就多查一遍 */
  }
}

function clearStamp(root) {
  try {
    fs.unlinkSync(stampPath(root));
  } catch {
    /* 没有就算了 */
  }
}

/**
 * 检查 +（可选）自动修复。
 *
 * ## 结果缓存（2026-12-06）
 *
 * 每次 `npm run dev` 都要跑 4 次 `icacls`（仓库根、node_modules/electron、
 * electron.exe、out），每次约 80ms —— 这是启动里最纯粹的一笔固定开销，
 * 而「完整性标签是不是 Medium」在几分钟内几乎不会变：只有沙箱工具
 * （DSH 的 workspace-write）会打 Low，而它不会在一次编辑期间反复切。
 *
 * 所以「刚查过且全部正常」可以复用 `cacheMs`（默认 10 分钟）：
 * 命中时一个进程都不起，直接放行。**只缓存成功结果** —— 一旦发现 Low，
 * 立刻删掉缓存并照常修复，失败路径永远走完整检查。
 *
 * 失效条件：TTL 到期、root 变了、缓存文件被删。
 * 想强制重查：`node tools/fix-integrity.mjs --force`，或把环境变量
 * `MA_INTEGRITY_TTL_MS=0`（启动器会把环境原样传给子进程）。
 *
 * @param {{ root?: string, quiet?: boolean, autoFix?: boolean, cacheMs?: number, force?: boolean }} opts
 * @returns {{ ok: boolean, repaired: string[], remaining: string[], targets: Array<Record<string, unknown>>, cached?: boolean }}
 */
export function ensureIntegrity({
  root = DEFAULT_ROOT,
  quiet = false,
  autoFix = true,
  cacheMs = defaultCacheMs(),
  force = false,
} = {}) {
  if (process.platform !== 'win32') {
    return { ok: true, repaired: [], remaining: [], targets: [] };
  }

  if (!force && cacheMs > 0) {
    const hit = readStamp(root, cacheMs);
    if (hit) {
      if (!quiet) console.log(`[integrity] 跳过检查（${Math.round((Date.now() - hit.at) / 1000)} 秒前确认过全部 Medium）`);
      return { ok: true, repaired: [], remaining: [], targets: [], cached: true };
    }
  }

  const targets = targetsFor(root).filter((t) => fs.existsSync(t.path) || t.required);
  if (!fs.existsSync(root)) {
    const msg = `[integrity] 找不到工作区：${root}`;
    if (quiet) console.error('[integrity] workspace not found: ' + root);
    else console.error(msg);
    return { ok: false, repaired: [], remaining: ['root'], targets: [] };
  }

  const readAll = () => targets.map((t) => ({ ...t, state: readIntegrity(t.path) }));
  let rows = readAll();
  const low = rows.filter((r) => r.state.level === 'low');

  if (low.length === 0) {
    writeStamp(root);
    if (!quiet) {
      const summary = rows
        .map((r) => `${r.label}=${r.state.level}`)
        .join(' · ');
      console.log(`[integrity] 全部正常（${summary}）`);
    }
    return { ok: true, repaired: [], remaining: [], targets: rows };
  }

  // 一旦发现 Low，缓存立刻作废：修复失败时下次必须重新查，不能被「上次是好的」骗过去
  clearStamp(root);

  const names = low.map((r) => r.label).join('、');
  if (quiet) console.log(`[integrity] Low Mandatory Level found: ${names}; repairing...`);
  else console.warn(`[integrity] 发现 Low 完整性标签：${names} —— Electron 44 会秒退，开始修复…`);

  const repaired = [];
  if (autoFix) {
    for (const r of low) {
      const res = setIntegrity(r.path, { recursive: r.recursive, file: r.file });
      if (res.ok) repaired.push(r.label);
      else if (!quiet) {
        console.error(`[integrity] 修复 ${r.label} 失败：${res.text.trim().slice(0, 500)}`);
      }
    }
    // 给 icacls 一点落盘时间；紧接着再读一次才是真实结果。
    rows = readAll();
  }

  const remaining = rows.filter((r) => r.state.level === 'low').map((r) => r.label);
  const ok = remaining.length === 0;

  if (ok) {
    writeStamp(root);
    if (quiet) console.log(`[integrity] repaired: ${repaired.join(', ') || 'ok'}`);
    else console.log(`[integrity] 已修复为 Medium：${repaired.join('、') || '（无需改动）'}`);
  } else {
    if (quiet) {
      console.error(`[integrity] Low label REMAINS on: ${remaining.join(', ')}`);
      console.error('[integrity] run tools\\fix-integrity.cmd outside DSH (or from a full-access session)');
    } else {
      console.error(`[integrity] 仍为 Low：${remaining.join('、')}`);
      console.error('[integrity] 请在 DSH 之外双击 tools\\fix-integrity.cmd（或用完全权限会话）再试。');
    }
  }

  return { ok, repaired, remaining, targets: rows };
}

/* ------------------------------ CLI ------------------------------ */

const isMain =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMain) {
  const argv = process.argv.slice(2);
  const quiet = argv.includes('--quiet') || argv.includes('--auto');
  const force = argv.includes('--force');
  const pi = argv.indexOf('--path');
  const root = pi >= 0 && argv[pi + 1] ? path.resolve(argv[pi + 1]) : DEFAULT_ROOT;
  const result = ensureIntegrity({ root, quiet, force });
  process.exitCode = result.ok ? 0 : 1;
}
