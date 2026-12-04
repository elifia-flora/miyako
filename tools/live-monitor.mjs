#!/usr/bin/env node
/**
 * live-monitor.mjs — 监控窗口的**真机**验证：起一个实例、用 CDP 开窗口、真加目录、
 * 真丢文件、看有没有建出作品，最后截图。
 *
 * 为什么还要这一支（`monitor-selftest.mjs` 已经验过服务）：
 *   那支只验到「主进程这条链路」，界面长什么样、状态色对不对、四个按钮会不会掉行，
 *   只有把真应用跑起来才看得见。`capturePage` 那一套在冒烟里（`smoke-rec-manager.png`），
 *   但冒烟整轮要三分钟且依赖一堆 fixture；这一支只干这一件事，几十秒。
 *
 * 两个必须知道的坑：
 *   1. **dev 下没有 profile 隔离。** `index.ts` 会把 userData 按回 `%APPDATA%\music-atlas`
 *      （`--user-data-dir` 被覆盖），所以这里读写的 config.json 是**你真实那份**。
 *      脚本开头记下 `monitor.dirs`，收尾一定恢复；跑的时候最好别同时开着另一个实例
 *      （单实例锁也是按 userData 分的，会互相抢）。
 *   2. 数据目录用 `MA_DATA_DIR` 指到临时副本 —— 这条是有效的，真实 `data/` 不会被碰。
 *
 *   node tools/live-monitor.mjs        # 通过则写 shots/live-monitor-1.png / -2.png
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { electronExe } from './electron-path.mjs';

const root = path.resolve(import.meta.dirname, '..');
const exe = electronExe(root);
const PORT = 9361;

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-live-'));
const profile = path.join(tmp, 'profile');
const data = path.join(tmp, 'data');
const watchDir = path.join(tmp, 'watch');
fs.mkdirSync(profile, { recursive: true });
fs.cpSync(path.join(root, 'data'), data, { recursive: true });
fs.mkdirSync(watchDir, { recursive: true });

/** 一个真能解析的 0.25s / 8kHz / 单声道 WAV，别用假字节 —— 要验的是「真能建档」 */
function wav(seed) {
  const rate = 8000;
  const n = Math.round(rate * 0.25);
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVE', 8);
  buf.write('fmt ', 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) buf.writeInt16LE(Math.round(8000 * Math.sin((2 * Math.PI * (200 + seed * 80) * i) / rate)), 44 + i * 2);
  return buf;
}

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE;
delete env.NODE_OPTIONS;
env.MA_DATA_DIR = data;

const args = ['.', `--user-data-dir=${profile}`, `--remote-debugging-port=${PORT}`, '--remote-allow-origins=*'];
console.log('[live] 启动', exe);
const child = spawn(exe, args, { cwd: root, env, stdio: 'ignore' });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function findPage() {
  for (let i = 0; i < 80; i++) {
    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/json/list`);
      const list = await res.json();
      const page = list.find((t) => t.type === 'page' && /index\.html/.test(t.url));
      if (page?.webSocketDebuggerUrl) return page;
    } catch {
      /* 还没起来 */
    }
    await sleep(300);
  }
  throw new Error('CDP 端口上没等到主窗口');
}

let id = 0;
function cdp(wsUrl) {
  const ws = new WebSocket(wsUrl);
  const waiting = new Map();
  ws.addEventListener('message', (ev) => {
    const msg = JSON.parse(ev.data);
    const w = waiting.get(msg.id);
    if (!w) return;
    waiting.delete(msg.id);
    if (msg.error) w.reject(new Error(JSON.stringify(msg.error)));
    else w.resolve(msg.result);
  });
  const ready = new Promise((res, rej) => {
    ws.addEventListener('open', res);
    ws.addEventListener('error', rej);
  });
  return {
    ready,
    send(method, params = {}) {
      const mid = ++id;
      return new Promise((resolve, reject) => {
        waiting.set(mid, { resolve, reject });
        ws.send(JSON.stringify({ id: mid, method, params }));
      });
    },
    close: () => ws.close(),
  };
}

const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
};

try {
  const page = await findPage();
  const conn = cdp(page.webSocketDebuggerUrl);
  await conn.ready;
  await conn.send('Runtime.enable');
  await conn.send('Page.enable');

  const evaluate = async (expression) => {
    const r = await conn.send('Runtime.evaluate', { expression, awaitPromise: true, returnByValue: true });
    if (r.exceptionDetails) throw new Error(`求值失败：${r.exceptionDetails.text} ${JSON.stringify(r.exceptionDetails.exception?.description ?? '')}`);
    return r.result?.value;
  };

  /**
   * dev 模式下 `index.ts` 会把 userData 按回 `%APPDATA%\music-atlas`（`--user-data-dir` 被覆盖），
   * 所以 config.json 是**用户真实那份**。这里问 app 要路径，并且在收尾把它恢复原样。
   */
  const cfgPath = await evaluate('window.api.config.get().then((c) => c.path)');
  const cfgBefore = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  const origDirs = cfgBefore.monitor?.dirs ?? [];
  console.log('[live] config.json =', cfgPath, '原 monitor.dirs =', origDirs.length);
  globalThis.__origDirs = origDirs;

  // 等渲染层把 __app 挂上（did-finish-load 之后还有一轮 mount）
  for (let i = 0; i < 60; i++) {
    const has = await evaluate('!!(window.__app && window.__app.monitor)');
    if (has) break;
    await sleep(250);
  }

  /* ---------- 1. 空态窗口 ---------- */
  await evaluate('window.__app.monitor(true)');
  await sleep(500);
  const empty = await evaluate(`(() => {
    const m = document.querySelector('.modal.md');
    if (!m) return { open: false };
    return {
      open: true,
      title: m.querySelector('.md-head h3')?.textContent?.trim(),
      closeBtn: m.querySelector('.md-head .chip')?.textContent?.trim(),
      addBtn: m.querySelector('.md-add .chip.primary')?.textContent?.trim(),
      placeholder: m.querySelector('.md-path-input')?.placeholder,
      placeholderColor: getComputedStyle(m.querySelector('.md-path-input'), '::placeholder').color,
      emptyText: m.querySelector('.md-empty')?.textContent?.trim(),
      sidebar: !!m.querySelector('.md-list'),
      logBtn: m.querySelector('.md-foot .chip')?.textContent?.trim(),
    };
  })()`);
  ok(empty.open, '监控窗口没打开');
  ok(empty.title === '监控指定路径的文件变化', `标题不对：${empty.title}`);
  ok(!!empty.addBtn, '缺少「添加目录」按钮');
  ok(!!empty.placeholder, '路径输入框没有 placeholder');
  ok(!!empty.emptyText, '空态没有说明句');
  ok(!!empty.logBtn, '缺少「打开日志目录」');

  /* ---------- 2. 加目录 → 真扫描 → 真建档 ---------- */
  fs.writeFileSync(path.join(watchDir, '天山雪.wav'), wav(1));
  fs.writeFileSync(path.join(watchDir, '夜航.wav'), wav(2));

  await evaluate(`window.api.monitor.add(${JSON.stringify(watchDir)})`);
  await sleep(6000); // 扫描：两次稳定性采样 + 哈希 + 建档

  const afterScan = await evaluate(`window.api.monitor.snapshot()`);
  const d = afterScan?.dirs?.[0] ?? {};
  ok(!!d.path, `快照里没有这个目录：${JSON.stringify(afterScan?.dirs)}`);
  ok(d.added === 2, `应新登记 2 首，实际 added=${d.added}`);
  ok(d.status === 'watching' || d.status === 'scanning', `状态应该是绿色档，实际 ${d.status}`);
  ok(d.tone === 'ok' || d.tone === 'warn', `语义色不对：${d.tone}`);

  const tracks = await evaluate(`window.api.tracks.list({})`);
  const titles = (Array.isArray(tracks) ? tracks : tracks?.rows ?? []).map((t) => t.title);
  ok(titles.includes('天山雪') && titles.includes('夜航'), `库里没出现这两首：${titles.slice(0, 8).join('/')}`);
  ok(fs.existsSync(path.join(data, 'tracks')), 'data/tracks 不存在');
  const jsonFiles = fs.existsSync(path.join(data, 'tracks')) ? fs.readdirSync(path.join(data, 'tracks')) : [];
  ok(jsonFiles.some((f) => f.includes('天山雪')), `作品 JSON 没落到磁盘：${jsonFiles.slice(0, 6).join(',')}`);

  /* ---------- 3. 界面重画后截图 ---------- */
  await evaluate('window.__app.monitor(false)');
  await evaluate('window.__app.monitor(true)');
  await sleep(700);
  const shot1 = await conn.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('shots/live-monitor-1.png', Buffer.from(shot1.data, 'base64'));

  const ui = await evaluate(`(() => {
    const m = document.querySelector('.modal.md');
    const row = m?.querySelector('.md-row');
    if (!row) return { rows: 0 };
    const dot = row.querySelector('.md-dot');
    const st = row.querySelector('.md-status');
    return {
      rows: m.querySelectorAll('.md-row').length,
      statusText: st?.textContent?.trim(),
      statusColor: getComputedStyle(st).color,
      dotColor: getComputedStyle(dot).color,
      pathText: row.querySelector('.md-path-text')?.textContent?.trim(),
      interval: row.querySelector('.md-num')?.value,
      checked: row.querySelector('.md-opt.check input')?.checked,
      counts: row.querySelector('.md-opts')?.textContent?.replace(/\\s+/g, ' ').trim(),
      hasError: !!row.querySelector('.md-row-err'),
      dupEmpty: m.querySelector('.md-dups-empty')?.textContent?.trim(),
      overflow: (() => {
        const r = row.getBoundingClientRect();
        const mm = m.getBoundingClientRect();
        return { rowW: Math.round(r.width), modalW: Math.round(mm.width), scrollH: m.querySelector('.md-body').scrollHeight, clientH: m.querySelector('.md-body').clientHeight };
      })(),
    };
  })()`);
  ok(ui.rows === 1, `应该只画一行，实际 ${ui.rows}`);
  ok(ui.statusText === '正在监控', `状态文案不对：${ui.statusText}`);
  ok(!ui.hasError, `不该有错误行：${ui.counts}`);
  ok(ui.interval === '30.0', `默认间隔应为 30.0，实际 ${ui.interval}`);
  ok(ui.checked === true, '「启动时刷新」默认应勾上');

  /* ---------- 4. 丢一份字节相同的副本 → 重复清单 ---------- */
  fs.copyFileSync(path.join(watchDir, '天山雪.wav'), path.join(watchDir, '天山雪 - 副本.wav'));
  await sleep(5000);
  const afterDup = await evaluate(`window.api.monitor.snapshot()`);
  ok(afterDup.duplicates.length === 1, `应报 1 条重复，实际 ${afterDup.duplicates.length}`);
  ok(afterDup.duplicates[0]?.existingTitle === '天山雪', `重复条目指向的作品不对：${JSON.stringify(afterDup.duplicates[0]?.existingTitle)}`);
  ok(afterDup.dirs[0].added === 3, `重复副本也要先登记，added 应为 3，实际 ${afterDup.dirs[0].added}`);

  await evaluate('window.__app.monitor(false)');
  await evaluate('window.__app.monitor(true)');
  await sleep(700);
  const shot2 = await conn.send('Page.captureScreenshot', { format: 'png' });
  fs.writeFileSync('shots/live-monitor-2.png', Buffer.from(shot2.data, 'base64'));
  const dupUi = await evaluate(`(() => {
    const m = document.querySelector('.modal.md');
    const row = m?.querySelector('.md-dup');
    return {
      rows: m?.querySelectorAll('.md-dup').length ?? 0,
      title: row?.querySelector('.md-dup-path')?.textContent?.trim(),
      of: row?.querySelector('.md-dup-of')?.textContent?.trim(),
      newLine: row?.querySelector('.md-dup-new')?.textContent?.trim(),
      buttons: [...(row?.querySelectorAll('.md-dup-acts .chip') ?? [])].map((b) => b.textContent.trim()),
      sameLine: (() => {
        const bs = [...(row?.querySelectorAll('.md-dup-acts .chip') ?? [])].map((b) => Math.round(b.getBoundingClientRect().top));
        return new Set(bs).size <= 1;
      })(),
    };
  })()`);
  ok(dupUi.rows === 1, `重复区应有一行，实际 ${dupUi.rows}`);
  ok(dupUi.buttons.length === 4, `重复动作应有 4 个，实际 ${dupUi.buttons.length}`);
  ok(dupUi.sameLine, '四个动作按钮掉行了');

  /* ---------- 5. 暂停/恢复、移除，配置是否落盘 ---------- */
  const dirId = afterDup.dirs[0].id;
  await evaluate(`window.api.monitor.setEnabled(${JSON.stringify(dirId)}, false)`);
  await sleep(300);
  const paused = await evaluate(`window.api.monitor.snapshot()`);
  ok(paused.dirs[0].status === 'paused', `暂停后状态应为 paused，实际 ${paused.dirs[0].status}`);
  ok(paused.dirs[0].tone === 'warn', `暂停应是橙色档，实际 ${paused.dirs[0].tone}`);
  const cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  ok(cfg.monitor?.dirs?.length === 1 && cfg.monitor.dirs[0].enabled === false, `config.json 没落盘：${JSON.stringify(cfg.monitor)}`);

  await evaluate(`window.api.monitor.setEnabled(${JSON.stringify(dirId)}, true)`);
  await sleep(1200);
  const resumed = await evaluate(`window.api.monitor.snapshot()`);
  ok(resumed.dirs[0].status !== 'paused', `恢复后仍显示暂停：${resumed.dirs[0].status}`);

  // 移除：配置要空，句柄要放掉
  await evaluate(`window.api.monitor.remove(${JSON.stringify(dirId)})`);
  const afterRemove = await evaluate(`window.api.monitor.snapshot()`);
  ok(afterRemove.dirs.length === 0, '移除后快照里还有目录');
  const cfg2 = JSON.parse(fs.readFileSync(cfgPath, 'utf8'));
  ok((cfg2.monitor?.dirs ?? []).length === 0, `移除后 config.json 没清：${JSON.stringify(cfg2.monitor)}`);

  conn.close();
} catch (e) {
  fails.push(`异常：${e?.message ?? e}`);
} finally {
  /**
   * 把用户真实的 config.json 的 monitor 段恢复成进来时的样子。
   * 这一步不能省：dev 下没有 profile 隔离，测试留下的目录会在用户下次开 app 时
   * 变成一个「目录不存在」的僵尸条目。
   */
  try {
    const p = process.env.APPDATA && path.join(process.env.APPDATA, 'music-atlas', 'config.json');
    if (p && fs.existsSync(p)) {
      const doc = JSON.parse(fs.readFileSync(p, 'utf8'));
      doc.monitor = { dirs: globalThis.__origDirs ?? [] };
      fs.writeFileSync(p, JSON.stringify(doc, null, 2) + '\n', 'utf8');
      console.log('[live] config.json 的 monitor 段已恢复');
    }
  } catch (e) {
    console.error('[live] 恢复 config.json 失败：', e?.message ?? e);
  }
  try {
    child.kill();
  } catch {
    /* ignore */
  }
  await sleep(600);
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch {
    /* Electron 可能还占着 profile，留给系统清 */
  }
}

if (fails.length) {
  console.error('✗ 失败：\n- ' + fails.join('\n- '));
  process.exit(1);
}
console.log('✓ 真机验证全部通过（截了两张图）');
