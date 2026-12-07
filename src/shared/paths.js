/**
 * 路径的「显示形态」。
 *
 * 存储与显示必须分开（2026-12-08）：
 *
 * - **存储**一律走 `monitorPathKey()` 的规范形式（正斜杠、无尾斜杠）——
 *   判重、拼接、`path.resolve` 都依赖它是唯一的。库里现在还有 202 条反斜杠、
 *   4 条正斜杠的混用，正是「谁产生就在哪决定斜杠」的后果。
 * - **显示**才按平台转换：Windows 上本地路径显示反斜杠、目录末尾补一个 `\`
 *   （和文件区分开，也方便整条复制去 Everything / 地址栏搜索）；
 *   网络链接原样保留 —— 浏览器只认 `/`。
 *
 * 这个模块是纯函数，不 import node:path：渲染层、主进程、单测共用。
 */

/**
 * 是不是 URL（含 `file://`）。
 *
 * 本地路径只有一个冒号（`C:\` 或 `C:/`），不会命中 `://`，所以不会被误判成 URL。
 * `file:///C:/a.flac` 会命中 —— 它是合法的 URI，按 URL 处理（原样显示）。
 */
export function isUrl(s) {
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(String(s ?? '').trim());
}

/**
 * 本地路径 → 该平台的显示形态。
 *
 * @param {string} p 存储里的路径（哪种斜杠都行）
 * @param {{ platform?: string }} [opts] `process.platform`
 * @returns {string}
 */
export function displayPath(p, options = {}) {
  const { platform } = /** @type {{ platform?: string }} */ (options);
  const s = String(p ?? '');
  if (!s) return s;
  if (platform !== 'win32') return s;
  if (isUrl(s)) return s;
  // 只替换正斜杠；反斜杠本来就是原生的，重复替换会破坏 `\\server\share`
  let out = s.replace(/\//g, '\\');
  /**
   * 盘符统一大写。`c://users//...` 是历史导入把路径折成小写留下的（当时用
   * `monitorPathKey` 的折叠结果写了库），目录段的大小写已经还原不了，
   * 但盘符至少该是 Windows 的写法 —— 否则一条路径看着像被“弄坏”了。
   */
  out = out.replace(/^([a-z]):/, (_, d) => d.toUpperCase() + ':');
  return out;
}

/**
 * 目录 → 该平台的显示形态，**末尾补一个分隔符**。
 *
 * 目录和文件在视觉上要能分开：`C:\Music` 可能是个没有扩展名的文件，
 * `C:\Music\` 一眼就是目录。盘符根 `C:\` 已经带分隔符，不重复加。
 *
 * @param {string} p
 * @param {{ platform?: string }} [opts]
 * @returns {string}
 */
export function displayDir(p, options = {}) {
  const { platform } = /** @type {{ platform?: string }} */ (options);
  const s = displayPath(p, { platform });
  if (!s) return s;
  if (isUrl(s)) return s;
  const sep = platform === 'win32' ? '\\' : '/';
  if (s.endsWith(sep)) return s;
  return s + sep;
}
