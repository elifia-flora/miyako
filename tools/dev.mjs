#!/usr/bin/env node
/**
 * `npm run dev` / `npm run start` 的启动器。
 *
 * 为什么不直接 `electron-vite dev|preview`：
 * 编辑器 / 终端（VS Code、WorkBuddy 之类）经常往环境里塞 `ELECTRON_RUN_AS_NODE=1`。
 * 那个变量会让 electron.exe **退化成纯 Node**，于是主进程一行 `app.whenReady()` 都跑不到，
 * 进程立刻退出；VS Code 看到任务结束就显示「终端将被任务重用，已关闭」。
 *
 * 用法：
 *   node tools/dev.mjs            # electron-vite dev（主进程 + preload + 渲染层，慢但什么都热更新）
 *   node tools/dev.mjs preview    # electron-vite preview（npm start）
 *   node tools/dev.mjs --fast     # 只起渲染层 dev server，直接拉起已经打好的 out/（约省 2 秒）
 *   node tools/dev.mjs --force    # 跳过「已有实例」预检，强行再起一套
 * 其余参数原样转给 electron-vite。
 */
import fs from 'node:fs';
import { spawn, spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { ensureIntegrity } from './fix-integrity.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

// `--force` / `--fast` 是本脚本的开关，不转给 electron-vite（它不认识，会当参数错误）
const rawArgv = process.argv.slice(2);
const force = rawArgv.includes('--force');
const fast = rawArgv.includes('--fast');
const argv = rawArgv.filter((a) => a !== '--force' && a !== '--fast');
const command = argv[0] === 'preview' || argv[0] === 'dev' ? argv[0] : 'dev';
const extra = argv[0] === command ? argv.slice(1) : argv;

const env = { ...process.env };
if (env.ELECTRON_RUN_AS_NODE !== undefined) {
  console.log('[dev] 清掉继承来的 ELECTRON_RUN_AS_NODE（否则 electron 会退化成纯 Node，窗口不会出现）');
  delete env.ELECTRON_RUN_AS_NODE;
}
/**
 * 编辑器常通过 NODE_OPTIONS 注入 `--require ...shim`。那是给命令行用的，
 * 不该进应用：应用自己在写 JSON，被 shim 接管会变慢甚至超时。
 */
if (env.NODE_OPTIONS) {
  console.log('[dev] 清掉继承来的 NODE_OPTIONS（不把编辑器的 require shim 带进应用）');
  delete env.NODE_OPTIONS;
}

/* ==================== 启动前预检：别让僵尸实例越攒越多 ==================== */

/**
 * 这一段的来由（2026-12-06）：
 *
 * 主进程在 `whenReady` 之前就拿单实例锁，拿不到会 `app.quit()` —— **窗口一秒都不会出现**。
 * 而 electron-vite 的 dev server 是另一个进程，它不会跟着退出，于是每撞一次锁就多留一个
 * 占着 517x 的僵尸：占端口、监听整棵源码树、吃 CPU。下次再跑就落到 5174、5175……
 * 用户看到的现象是「命令跑完了，半天没窗口」，重试几次之后「有时候特别慢」。
 *
 * 所以启动前先看一眼：
 *   1. 日志里最后一次 `lock=true` 的那个 pid 还活着 → 应用正在运行，说清楚，不要白等；
 *   2. 上次我们自己起的 dev server 还活着、但应用已经没了 → 那是残留，直接清掉。
 *
 * 状态文件放在 `logs/`（已 gitignore），写的是**我们自己起的那个子进程**的 pid，
 * 不靠扫端口去猜别的进程 —— 不能误杀同一台机器上别的项目的 dev server。
 */
const STATE = path.join(root, 'logs', 'dev-server.json');

/** 进程还在吗。Windows 上没有 pid 0 信号，`kill(pid, 0)` 是 Node 提供的「仅探测」用法 */
function alive(pid) {
  if (!Number.isFinite(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    // EPERM = 进程存在但没权限发信号，仍算活着
    return e && e.code === 'EPERM';
  }
}

/** 日志里最后一个成功拿到锁的 pid */
function lastAppPid() {
  try {
    const lines = fs.readFileSync(path.join(root, 'logs', 'boot.log'), 'utf8').split(/\r?\n/);
    for (let i = lines.length - 1; i >= 0; i--) {
      const m = /pid=(\d+) lock=true/.exec(lines[i]);
      if (m) return Number(m[1]);
    }
    return null;
  } catch {
    return null;
  }
}

function readState() {
  try {
    return JSON.parse(fs.readFileSync(STATE, 'utf8'));
  } catch {
    return null;
  }
}

function writeState(pid) {
  try {
    fs.mkdirSync(path.dirname(STATE), { recursive: true });
    fs.writeFileSync(STATE, JSON.stringify({ pid, at: Date.now() }), 'utf8');
  } catch {
    /* 写不了状态只是少了下次的清理能力，不该拦住启动 */
  }
}

function dropState() {
  try {
    fs.unlinkSync(STATE);
  } catch {
    /* 没有就算了 */
  }
}

function killTree(pid) {
  if (process.platform === 'win32') {
    // /T：连同 electron 子进程一起；/F：不给它弹「是否结束」的框
    spawnSync('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true, stdio: 'ignore' });
  } else {
    try {
      process.kill(pid, 'SIGTERM');
    } catch {
      /* 已经没了 */
    }
  }
}

const state = readState();
const runningApp = lastAppPid();

if (!force && runningApp && alive(runningApp)) {
  console.error(`[dev] 已经有一个 miyako 在运行（PID ${runningApp}），窗口应该还开着。`);
  if (state && alive(state.pid)) console.error(`[dev] 它的开发服务器也还在（PID ${state.pid}）。`);
  console.error('[dev] 再跑一次只会被单实例锁挡掉：窗口不会换新的，代码改了也不会生效。');
  console.error('[dev] 先关掉那个窗口（或 Ctrl+C 那个终端）再启动；确实要强开请加 --force。');
  process.exit(1);
}

if (state && alive(state.pid)) {
  killTree(state.pid);
  console.log(`[dev] 清掉上次残留的开发服务器（PID ${state.pid}）`);
}
dropState();

/* ==================== 完整性标签 ==================== */

/*
 * 整个仓库被打上 Low 完整性标签时，Electron 44 的沙箱不接受 —— 窗口秒退、退出码
 * 0x80000003、日志里一条都没有。修不掉就停在这里，别再去启动一个马上消失的窗口。
 * 检查结果会缓存 10 分钟（见 tools/fix-integrity.mjs 头部），所以正常启动不花这 0.3 秒。
 */
const integrity = ensureIntegrity({ root, quiet: true });
if (!integrity.ok) {
  console.error('[dev] 工作区完整性仍是 Low，Electron 起不来。请双击 tools\\fix-integrity.cmd 后再试。');
  process.exit(1);
}

// 直接跑 JS 入口，不要经 .cmd + shell：否则 Node 会警告参数未转义，
// VS Code 的终端里多一行 DeprecationWarning，看着像又失败了。
const cli = path.join(root, 'node_modules', 'electron-vite', 'bin', 'electron-vite.js');

/**
 * 完整路径：主进程 / preload / 渲染层一起交给 electron-vite。
 *
 * 便宜的时候（什么都没改）也便宜不了 —— 它每次都会重新打一遍主进程包，
 * 实测「npm → 可以敲命令」这一段 5.5 秒里，它自己占了 2.2 秒（初始化 1.0 + 打包 1.2）。
 */
function runFull() {
  const child = spawn(process.execPath, [cli, command, ...extra], {
    cwd: root,
    env,
    stdio: 'inherit',
  });
  writeState(child.pid);
  child.on('exit', (code, signal) => {
    dropState();
    if (signal) process.kill(process.pid, signal);
    else process.exit(code ?? 0);
  });
}

/* ==================== 快启动（--fast） ==================== */

/**
 * 为什么要有它：
 *
 * 平时改的九成是渲染层，但 `electron-vite dev` 每次启动都要先初始化插件、再把主进程
 * 整包重打一遍（76 个模块 → 1.2 秒），哪怕 `src/main` 一个字节没动。这部分纯粹是白等。
 *
 * 快启动改成：只起渲染层的 dev server（`--rendererOnly`，实测 1.2 秒，含它自己的初始化），
 * 然后用**已经打好的** `out/main` 直接拉起 Electron（它会读 `ELECTRON_RENDERER_URL` 去连 dev server）。
 *
 * 代价必须说清楚：**主进程 / preload 的改动不会自动生效**，也不会因为改了主进程而重启。
 * 所以启动前先比一遍 mtime —— 只要 `src/main` / `src/preload` / 配置文件里有一个比
 * `out/main/index.js` 新，就退回完整路径，绝不让你对着旧代码调半天还以为没生效。
 */

/** 递归收集一批目录下所有源文件的 mtime 最大值 */
function newestMtime(paths) {
  let newest = 0;
  let missing = [];
  const walk = (p) => {
    let st;
    try {
      st = fs.statSync(p);
    } catch {
      missing.push(p);
      return;
    }
    if (st.isDirectory()) {
      for (const name of fs.readdirSync(p)) walk(path.join(p, name));
    } else {
      if (st.mtimeMs > newest) newest = st.mtimeMs;
    }
  };
  for (const p of paths) walk(p);
  return { newest, missing };
}

/** 快启动能不能用：out/ 得齐，而且源码不能比产物新 */
function fastBlocker() {
  const outMain = path.join(root, 'out', 'main', 'index.js');
  const outPreload = path.join(root, 'out', 'preload', 'index.js');
  for (const f of [outMain, outPreload]) {
    if (!fs.existsSync(f)) return `还没有 ${path.relative(root, f)}（先跑一次 npm run dev）`;
  }
  const built = Math.min(fs.statSync(outMain).mtimeMs, fs.statSync(outPreload).mtimeMs);
  const { newest } = newestMtime(
    ['src/main', 'src/preload', path.join(root, 'electron.vite.config.ts'), path.join(root, 'package.json')]
      .filter((p) => fs.existsSync(p))
  );
  if (newest > built) {
    const t = new Date(newest).toLocaleTimeString('zh-CN');
    return `主进程 / preload 源码比 out/ 新（最后一次改动 ${t}），这次走完整构建`;
  }
  return null;
}

function electronBinary() {
  const dist = path.join(root, 'node_modules', 'electron', 'dist');
  if (process.platform === 'win32') return path.join(dist, 'electron.exe');
  if (process.platform === 'darwin') return path.join(dist, 'Electron.app', 'Contents', 'MacOS', 'Electron');
  return path.join(dist, 'electron');
}

function runFast() {
  const server = spawn(process.execPath, [cli, command, '--rendererOnly', ...extra], {
    cwd: root,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  writeState(server.pid);

  let app = null;
  let started = false;
  let exited = false;

  const stop = (code) => {
    if (exited) return;
    exited = true;
    dropState();
    killTree(server.pid);
    if (app) killTree(app.pid);
    process.exit(code ?? 0);
  };

  const onLine = (line) => {
    // dev server 的地址只说一次，抓到就起应用
    const m = !started && /Local:\s+(http:\/\/\S+)/.exec(line);
    if (!m) return;
    started = true;
    const url = m[1].replace(/\/$/, '');
    const bin = electronBinary();
    if (!fs.existsSync(bin)) {
      console.error(`[dev] 找不到 electron：${bin}`);
      stop(1);
      return;
    }
    app = spawn(bin, ['.'], { cwd: root, env: { ...env, ELECTRON_RENDERER_URL: url }, stdio: 'inherit' });
    app.on('exit', (code) => stop(code ?? 0));
  };

  const pipe = (stream, channel) => {
    let buf = '';
    stream.setEncoding('utf8');
    stream.on('data', (chunk) => {
      buf += chunk;
      const lines = buf.split(/\r?\n/);
      buf = lines.pop() ?? '';
      for (const line of lines) {
        if (line.trim()) channel.write(line + '\n');
        onLine(line);
      }
    });
  };
  pipe(server.stdout, process.stdout);
  pipe(server.stderr, process.stderr);

  server.on('exit', (code) => {
    if (!started) {
      console.error('[dev] 渲染层 dev server 没能起来，退回完整路径…');
      exited = true;
      dropState();
      runFull();
      return;
    }
    if (app) stop(code ?? 0);
  });

  console.log('[dev] 快启动：只起渲染层 + 已打好的 out/（主进程改动需要重跑 npm run dev）');
}

if (fast) {
  const why = fastBlocker();
  if (why) {
    console.log(`[dev] ${why}`);
    runFull();
  } else {
    runFast();
  }
} else {
  runFull();
}
