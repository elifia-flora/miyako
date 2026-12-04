/**
 * monitor-selftest.mjs — 监控目录的「真实文件系统」自检。
 *
 * 为什么单独一支脚本而不是 tests/：
 *   `npm test` 只跑纯函数（`src/shared/*.js`），主进程的 TS 进不去。
 *   但「走目录 → 收音频 → 判定 → 事件 → 防抖 → 稳定性 → 登记」这一大段
 *   只有碰真文件才验得出来。这里用 esbuild 把 `src/main/monitor.ts` 单独打成一个包、
 *   把 electron 换成空壳、给一个假库（只回答 all()/get()），就能在纯 node 里跑整套。
 *
 * 什么时候跑：
 *   - 改过 `src/main/monitor.ts` / `src/shared/monitor.js` 之后；
 *   - 应用 build 不起来、跑不了冒烟的时候（这是那时唯一能验这条路的办法）。
 *
 * 注意：假库让「写库」必然失败，所以断言看的是**计数与状态**，不是真建档。
 * 真建档要用真库，那得靠冒烟。
 *
 *   node tools/monitor-selftest.mjs
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { build } from 'esbuild';

const root = process.cwd();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'ma-mon-'));

// electron 空壳：monitor.ts 只在「回收站 / 删除」那两条用到 shell
const shim = path.join(tmp, 'electron-shim.mjs');
fs.writeFileSync(
  shim,
  `export const shell = { trashItem: async () => {}, openPath: async () => '' };
export const dialog = { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) };
export const nativeImage = { createFromPath: () => ({ isEmpty: () => true, getSize: () => ({ width: 0 }) }) };
export const app = { getPath: () => '' };
export default { shell, dialog, nativeImage, app };
`,
  'utf8'
);

const outfile = path.join(tmp, 'monitor.mjs');
await build({
  entryPoints: [path.join(root, 'src/main/monitor.ts')],
  bundle: true,
  format: 'esm',
  platform: 'node',
  target: 'node20',
  outfile,
  external: ['better-sqlite3'],
  alias: { electron: shim },
  logLevel: 'warning',
});

const { walkTree, scanFolderForImport, MonitorService } = await import(`file://${outfile.replace(/\\/g, '/')}`);

const fails = [];
const ok = (cond, msg) => {
  if (!cond) fails.push(msg);
};

/* ---------------- 造一棵目录树 ---------------- */
const tree = path.join(tmp, 'music');
fs.mkdirSync(path.join(tree, 'disc 1', 'inner'), { recursive: true });
fs.mkdirSync(path.join(tree, '.hidden'), { recursive: true });
fs.writeFileSync(path.join(tree, 'a.flac'), 'x');
fs.writeFileSync(path.join(tree, 'B.MP3'), 'x');
fs.writeFileSync(path.join(tree, 'cover.jpg'), 'x');
fs.writeFileSync(path.join(tree, 'notes.txt'), 'x');
fs.writeFileSync(path.join(tree, 'disc 1', 'c.wav'), 'x');
fs.writeFileSync(path.join(tree, 'disc 1', 'inner', 'd.m4a'), 'x');
fs.writeFileSync(path.join(tree, '.hidden', 'e.flac'), 'x');

/* 1. 递归走树：收音频、跳过隐藏目录与非音频 */
const walk = await walkTree(tree);
const names = walk.files.map((f) => path.basename(f)).sort();
ok(
  JSON.stringify(names) === JSON.stringify(['B.MP3', 'a.flac', 'c.wav', 'd.m4a']),
  `walkTree 收错了文件：${names.join(',')}`
);
ok(walk.dirs.length === 3, `walkTree 子目录数应为 3（根 + disc 1 + inner，.hidden 被跳过），实际 ${walk.dirs.length}`);
ok(walk.truncated === false, 'walkTree 不该截断');

/* 2. 上限截断 */
const capped = await walkTree(tree, { limit: 2 });
ok(capped.files.length === 2 && capped.truncated === true, 'limit 没有生效');

/* 3. 只要目录不要文件（对账 watcher 用） */
const dirsOnly = await walkTree(tree, { wantFiles: false });
ok(dirsOnly.files.length === 0 && dirsOnly.dirs.length === 3, `wantFiles:false 不对：文件 ${dirsOnly.files.length}，目录 ${dirsOnly.dirs.length}`);

/* 4. 假库：a.flac 已登记。故意写成「大写」，验证路径键归一（Windows 折大小写） */
const flacPath = path.join(tree, 'a.flac');
const registeredAs = flacPath.replace(/a\.flac$/, 'A.FLAC');
const fakeDb = {
  prepare() {
    return {
      all: () => [{ p: registeredAs }, { p: path.join(tmp, 'nope', 'z.flac') }],
    };
  },
};

const rec = await scanFolderForImport({ db: fakeDb, dataDir: tmp }, { path: tree, recursive: true });
ok(rec.error === null, `递归扫描不该报错：${rec.error}`);
ok(rec.scanned === 4, `递归应扫到 4 个音频，实际 ${rec.scanned}`);
ok(rec.skipped === 1, `已登记的 a.flac 应被跳过（大小写不敏感），实际跳过 ${rec.skipped}`);
ok(rec.paths.length === 3, `应剩 3 条待导入，实际 ${rec.paths.length}`);

/* 5. 不递归：只看这一层 */
const flat = await scanFolderForImport({ db: fakeDb, dataDir: tmp }, { path: tree, recursive: false });
ok(flat.scanned === 2, `非递归应只看到 2 个音频，实际 ${flat.scanned}`);
ok(flat.skipped === 1, '非递归也要跳过已登记');

/* 6. 错误路径：目录不存在 / 不是目录 */
const missing = await scanFolderForImport({ db: fakeDb, dataDir: tmp }, { path: path.join(tmp, 'nope') });
ok(missing.error === 'mon.err.dirMissing', `不存在的目录应报 dirMissing，实际 ${missing.error}`);
const notDir = await scanFolderForImport({ db: fakeDb, dataDir: tmp }, { path: path.join(tree, 'a.flac') });
ok(notDir.error === 'mon.err.notDir', `文件应报 notDir，实际 ${notDir.error}`);
const empty = await scanFolderForImport({ db: fakeDb, dataDir: tmp }, { path: '   ' });
ok(empty.error === 'mon.err.emptyPath', `空路径应报 emptyPath，实际 ${empty.error}`);

/* 7. 上限截断要报出来 */
const limited = await scanFolderForImport({ db: fakeDb, dataDir: tmp }, { path: tree, recursive: true, limit: 2 });
ok(limited.paths.length === 2 && limited.truncated === true, 'limit 截断没报出来');

/* ---------------- 8. 服务骨架：接入 / 状态 / 移除 / 退出 ---------------- */
{
  const cfg = { dirs: [] };
  const seen = [];
  const svc = new MonitorService({
    ctx: { db: fakeDb, dataDir: tmp },
    cfg: {
      get: () => ({ monitor: cfg }),
      update: (patch) => {
        if (patch?.monitor?.dirs) cfg.dirs = patch.monitor.dirs;
        return {};
      },
      file: path.join(tmp, 'config.json'),
    },
    syncJson: () => {},
    broadcast: (snap) => seen.push(snap),
    logDir: path.join(tmp, 'logs'),
  });
  svc.start();
  ok(svc.snapshot().dirs.length === 0, '空配置不该凭空有目录');

  const s1 = svc.add(path.join(tmp, 'not mounted'));
  ok(cfg.dirs.length === 1, '加目录必须写进配置（先落盘再监控）');
  ok(s1.dirs.length === 1, '快照里应有一条');
  await new Promise((r) => setTimeout(r, 120));
  const st = svc.snapshot().dirs[0];
  ok(st.status === 'missing', `不存在的目录应显示 missing，实际 ${st.status}`);
  ok(st.tone === 'bad', `missing 的语义色应是 bad，实际 ${st.tone}`);
  ok(!!st.lastError, '不存在时应有错误信息');

  let dupErr = '';
  try {
    svc.add(path.join(tmp, 'not mounted').toUpperCase());
  } catch (e) {
    dupErr = String(e?.message ?? e);
  }
  ok(dupErr === 'mon.err.dupPath', `同一路径加第二次应报 dupPath，实际「${dupErr}」`);

  const s2 = svc.remove(st.id);
  ok(s2.dirs.length === 0 && cfg.dirs.length === 0, '移除后快照与配置都该空');

  // 广播本身有 200ms 节流：等它真发出去再看
  await new Promise((r) => setTimeout(r, 260));
  ok(seen.length > 0, '状态变化应该广播过快照');
  svc.dispose();
  const log = fs.existsSync(path.join(tmp, 'logs', 'monitor.log'));
  ok(log, '日志文件应该被创建');
}

/* ---------------- 9. 真目录 + 真扫描：跑到 importOne，失败也只记错不崩 ---------------- */
{
  const live = path.join(tmp, 'live');
  fs.mkdirSync(path.join(live, 'sub'), { recursive: true });
  fs.writeFileSync(path.join(live, 'one.flac'), Buffer.alloc(4096, 1));
  fs.writeFileSync(path.join(live, 'sub', 'two.mp3'), Buffer.alloc(2048, 2));

  /** 只认 all()；get() 一律「库里没有」，于是登记会一路走到写库 —— 而写库必然失败 */
  const db2 = {
    prepare() {
      return { all: () => [], get: () => undefined };
    },
  };
  const notes = [];
  const svc = new MonitorService({
    ctx: { db: db2, dataDir: tmp },
    cfg: { get: () => ({ monitor: { dirs: [] } }), update: () => ({}), file: path.join(tmp, 'c.json') },
    syncJson: () => {},
    broadcast: (snap) => notes.push(snap),
    logDir: path.join(tmp, 'logs2'),
  });
  svc.start();
  svc.add(live);
  // 扫描是异步的：等它走完（两个文件各要三次采样 ≈ 1s 起）
  await new Promise((r) => setTimeout(r, 4500));
  const d = svc.snapshot().dirs[0];
  ok(!!d.lastScanAt, `真目录扫完之后应有 lastScanAt（实际 ${d.lastScanAt}）`);
  ok(d.status === 'watching' || d.status === 'scanning', `扫完应回到 watching，实际 ${d.status}`);
  ok(d.failed >= 1, `写库失败必须记进 failed 计数，实际 ${d.failed}`);
  ok(!!d.lastError, '写库失败必须有错误信息留在状态里');
  ok(d.skipped + d.added + d.failed >= 2, `两个音频都应该走到处理环节，实际 ${d.skipped + d.added + d.failed}`);

  /**
   * 事件通道：往目录里丢一个新文件，watcher → 防抖 → 稳定性 → 处理。
   * 写库依旧会失败（假库），所以看 failed 有没有再涨就够证明整条链路通了。
   */
  const before = d.failed + d.skipped + d.added;
  fs.writeFileSync(path.join(live, 'sub', 'three.wav'), Buffer.alloc(1024, 3));
  await new Promise((r) => setTimeout(r, 3500));
  const d2 = svc.snapshot().dirs[0];
  ok(
    d2.failed + d2.skipped + d2.added > before,
    `新文件应被 watcher 捕获并处理，处理数从 ${before} 变成 ${d2.failed + d2.skipped + d2.added}`
  );
  svc.dispose();
}

fs.rmSync(tmp, { recursive: true, force: true });

if (fails.length) {
  console.error('✗ 失败：\n- ' + fails.join('\n- '));
  process.exit(1);
}
console.log('✓ 扫描 / 识别 / 服务骨架 验证全部通过');
