#!/usr/bin/env node
/**
 * 生成「发布用」的 data 副本（`build/release-data/`），供 electron-builder 的
 * extraResources 打进入安装包。
 *
 * 为什么需要这一步（2026-12-07）：
 *
 * 1. **本机绝对路径不能进包**。`data/tracks/*.json` 里的 `timeline.audioPath` 是
 *    「这台机器上音频在哪」——`C:/Users/Administrator/.../assets/x.flac`、
 *    `H:\Music Production\...`。别的用户装上也找不到，且把自己的用户名与目录结构
 *    随 Release 发给了所有人。
 * 2. **更糟的是「路径命中」**：首次启动 seed 会 `fs.existsSync(audioPath)`，真命中
 *    就绑进库。发布包里若带着 `K:\Music` 这类大众路径，别人机器上恰好存在，
 *    就会去读一堆跟他无关的文件。monitor 的目录配置同理，所以一起剥。
 * 3. **gitignore 只挡 git，挡不住打包**。`extraResources` 直接 `from: data/tracks`
 *    会把本机**全部**档案打进去（含未提交的私人作品）。这里改成只取
 *    `git ls-files` 里登记过的那批 —— 也就是仓库里公开的那几十份。
 *
 * 用法：
 *   node tools/prepare-release-data.cjs          # 手动生成
 *   electron-builder 会通过 electron-builder.yml 的 beforePack 自动调用
 */
const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');

const ROOT = path.resolve(__dirname, '..');
const SRC = path.join(ROOT, 'data');
const OUT = path.join(ROOT, 'build', 'release-data');

/** 仓库里登记过的曲目档案；读不到 git 索引时退回整个目录（并明确警告） */
function trackedTrackFiles() {
  try {
    const listed = execFileSync('git', ['ls-files', '-z', '--', 'data/tracks'], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return listed
      .split('\0')
      .filter((f) => f && f.endsWith('.json') && !f.includes('/.archive/'))
      .map((f) => path.join(ROOT, f));
  } catch {
    console.warn(
      '[release-data] 读不到 git 索引，退回「整个 data/tracks」——' +
        '发布包里会带上本机未提交的档案，别在拿这棵工作树直接打包的前提下发布'
    );
    const dir = path.join(SRC, 'tracks');
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((f) => path.join(dir, f));
  }
}

/**
 * 递归剥掉「属于这台机器」的字段：
 * - 任何层级的 `audioPath`（作品档案里只有 `timeline.audioPath`）；
 * - 任何层级的 `monitor`（目录监控配置，正常不在作品档案里，防的是将来挪进来）。
 */
function stripDoc(node, stats) {
  if (Array.isArray(node)) {
    for (const v of node) stripDoc(v, stats);
    return;
  }
  if (!node || typeof node !== 'object') return;
  for (const key of Object.keys(node)) {
    if (key === 'monitor') {
      delete node[key];
      stats.monitor += 1;
      continue;
    }
    // `audioPath` 在发布档案里**连字段都不留**：值为 null 时也删，
    // 免得「有没有这个键」变成别人机器上的第三种状态（seed 缺键本来就当 null）
    if (key === 'audioPath') {
      if (typeof node[key] === 'string' && node[key]) stats.audioPath += 1;
      delete node[key];
      continue;
    }
    stripDoc(node[key], stats);
  }
}

function copyTree(from, to) {
  if (!fs.existsSync(from)) return 0;
  let n = 0;
  fs.mkdirSync(to, { recursive: true });
  for (const entry of fs.readdirSync(from, { withFileTypes: true })) {
    const src = path.join(from, entry.name);
    const dst = path.join(to, entry.name);
    if (entry.isDirectory()) n += copyTree(src, dst);
    else if (entry.isFile()) {
      fs.copyFileSync(src, dst);
      n += 1;
    }
  }
  return n;
}

function build() {
  fs.rmSync(OUT, { recursive: true, force: true });
  fs.mkdirSync(path.join(OUT, 'tracks'), { recursive: true });

  const stats = { audioPath: 0, monitor: 0, files: 0, skipped: 0 };
  for (const file of trackedTrackFiles()) {
    if (!fs.existsSync(file)) {
      stats.skipped += 1;
      continue;
    }
    let doc;
    try {
      doc = JSON.parse(fs.readFileSync(file, 'utf8'));
    } catch (err) {
      stats.skipped += 1;
      console.warn(`[release-data] 跳过解析失败的档案：${path.basename(file)}（${err.message}）`);
      continue;
    }
    stripDoc(doc, stats);
    fs.writeFileSync(
      path.join(OUT, 'tracks', path.basename(file)),
      JSON.stringify(doc, null, 2) + '\n',
      'utf8'
    );
    stats.files += 1;
  }

  const vocab = copyTree(path.join(SRC, 'vocab'), path.join(OUT, 'vocab'));
  const views = copyTree(path.join(SRC, 'views'), path.join(OUT, 'views'));

  console.log(
    `[release-data] ${stats.files} 份档案（跳过 ${stats.skipped}）· ` +
      `剥掉 audioPath ${stats.audioPath} 处、monitor ${stats.monitor} 处 · ` +
      `vocab ${vocab} 个文件、views ${views} 个文件 → ${path.relative(ROOT, OUT)}`
  );
  return stats;
}

module.exports = build;

// electron-builder 的 beforePack 会 require 这个文件并调用导出的函数；
// 直接 `node tools/prepare-release-data.cjs` 时走这里。
if (require.main === module) {
  try {
    build();
  } catch (err) {
    console.error('[release-data] 生成失败：', err);
    process.exit(1);
  }
}
