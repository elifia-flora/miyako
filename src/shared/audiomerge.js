/**
 * 「同名不同格式」的识别与音质比较。
 *
 * 这里只放**纯判断**：怎么认定两个文件是同一份录音、谁的音质更高。落库、改
 * `recording` 那些事在 `main/ipc/audiomerge.ts` —— 和 `monitor.js` / `roots.js`
 * 同一个分工，好处是这些规则能被 `node --test` 直接跑，不用起 Electron。
 */

/** 无损编码。顺序不代表高低 —— 同档内靠码率分。 */
const LOSSLESS = new Set(['flac', 'wav', 'aiff', 'aif', 'alac', 'ape', 'dsf', 'dff', 'wv']);

/** 认得出的有损编码（只用来判档，不参与排序） */
const LOSSY = new Set(['mp3', 'aac', 'm4a', 'ogg', 'oga', 'opus', 'wma', 'mp2']);

/** 从路径取扩展名（小写、不带点）。`a.tar.flac` → `flac` */
export function extOf(filePath) {
  const s = String(filePath ?? '');
  const i = s.lastIndexOf('.');
  if (i <= 0) return '';
  const ext = s.slice(i + 1).toLowerCase();
  // 扩展名不像扩展名（太长 / 带路径分隔符）就当没有
  return /^[a-z0-9]{1,8}$/.test(ext) ? ext : '';
}

function baseNameOf(filePath) {
  const s = String(filePath ?? '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i >= 0 ? s.slice(i + 1) : s;
}

function dirNameOf(filePath) {
  const s = String(filePath ?? '');
  const i = Math.max(s.lastIndexOf('/'), s.lastIndexOf('\\'));
  return i >= 0 ? s.slice(0, i) : '';
}

/**
 * 合并键：**同目录 + 去扩展名的文件名**（大小写折叠）。
 *
 * 为什么不是标题：实测 `北村友香 - Darkeater Midir` 的 mp3 标题来自 ID3
 * （`Darkeater Midir`），flac 当时读不到 Vorbis（后来修了），标题退回了文件名 ——
 * 同一份录音的两个文件，标题可以完全不同。
 *
 * 为什么必须同目录：不同专辑里的同名曲不该合并；文件名相同、目录不同，多半是两份东西。
 * 为什么不担心误合：同一个目录里不可能同时存在两个完全同名的文件，
 * `曲名.flac` 与 `曲名 (live).mp3` 去掉扩展名后也不一样。
 */
export function mergeKeyOf(filePath, { foldCase = true } = {}) {
  const p = String(filePath ?? '').trim();
  if (!p) return '';
  const dir = dirNameOf(p);
  const base = baseNameOf(p);
  const ext = extOf(p);
  const stem = ext ? base.slice(0, base.length - ext.length - 1) : base;
  if (!stem) return '';
  /**
   * 分隔符**统一成 `/` 再比较**，但绝不因此改动存下来的路径。
   *
   * 实测踩过：同一批文件的路径有的存 `/`（早期导入把折叠后的键写了库），
   * 有的存 `\`（`path.resolve` 之后）。两者必须视为同一个目录 ——
   * 否则同一目录下的 flac 和 mp3 会算成两个键，合并永远不触发。
   */
  const normDir = dir.replace(/[\\/]+$/, '').replace(/\\/g, '/');
  const key = normDir ? `${normDir}/${stem}` : stem;
  return foldCase ? key.toLowerCase() : key;
}

/**
 * 一份音频的音质画像。
 *
 * @param {{ format?: string, bits?: number, sampleRate?: number, channels?: number,
 *           fileSize?: number, durationMs?: number }} info
 * @returns {{ lossless: boolean, bps: number, bits: number, sampleRate: number,
 *            channels: number, format: string, known: boolean }}
 *
 * 码率用 `文件字节 × 8 ÷ 时长` 估，**不用「文件更大就更好」**：320kbps 的 mp3
 * 经常比 16bit/44.1kHz 的 flac 还大，只看体积会把 mp3 判成高音质。
 */
export function qualityOf(input) {
  // 默认参数只管 `undefined`；`null` / 字符串也得扛住 —— 这函数会被库里的原始行直接喂
  const info = input && typeof input === 'object' ? input : {};
  const format = String(info.format ?? '').toLowerCase();
  const bits = num(info.bits);
  const sampleRate = num(info.sampleRate);
  const channels = num(info.channels);
  const fileSize = num(info.fileSize);
  const durationMs = num(info.durationMs);

  const lossless = LOSSLESS.has(format);
  const known = lossless || LOSSY.has(format) || !!format;

  let bps = 0;
  if (fileSize > 0 && durationMs > 0) bps = Math.round((fileSize * 8000) / durationMs);
  // 时长读不出来（VBR mp3 常见）时，无损还能从「采样率×位深×声道」反推，有损只能认 0
  if (!bps && lossless && sampleRate > 0 && bits > 0) bps = sampleRate * bits * Math.max(1, channels || 2);

  return { lossless, bps, bits, sampleRate, channels, fileSize, format, known };
}

function num(v) {
  const n = Number(v);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

/**
 * 比较两份音质。返回 >0 表示 a 更好。
 *
 * 顺序是：**无损档 → 码率 → 位深 → 采样率 → 声道**。
 * 先分档是因为「码率」跨档不可比（见 `qualityOf` 的注释）。
 */
export function compareQuality(a, b) {
  const x = qualityOf(a);
  const y = qualityOf(b);
  if (x.lossless !== y.lossless) return x.lossless ? 1 : -1;

  /**
   * 两个**无损、且规格完全相同**（位深 / 采样率 / 声道）→ 解码出来是同一段 PCM，
   * 音质没有高低，只有「压得多紧」。这时保留体积小的那份：
   * 否则 `x.flac` 与 `x.wav` 同样是 16/44.1 时，WAV 字节多 → 码率高 → 被判成
   * 「更好的主音质」，用户看到「保留 wav」，听起来却一模一样，白占几十 MB。
   *
   * 规格不同（24/96 vs 16/44.1）仍然交给码率排 —— 那才是真的更高。
   */
  if (x.lossless && y.lossless) {
    if (x.bits === y.bits && x.sampleRate === y.sampleRate && x.channels === y.channels) {
      if (x.fileSize > 0 && y.fileSize > 0 && x.fileSize !== y.fileSize) {
        return x.fileSize < y.fileSize ? 1 : -1;
      }
      return 0;
    }
  }

  for (const k of ['bps', 'bits', 'sampleRate', 'channels']) {
    if (x[k] !== y[k]) return x[k] > y[k] ? 1 : -1;
  }
  return 0;
}


/** 一组里最好的那个的下标；空数组返回 -1，全不可比时给 0（先到先得） */
export function pickBest(list) {
  const arr = Array.isArray(list) ? list : [];
  if (!arr.length) return -1;
  let best = 0;
  for (let i = 1; i < arr.length; i++) {
    if (compareQuality(arr[i], arr[best]) > 0) best = i;
  }
  return best;
}

/**
 * 生效的策略。单曲设置优先，`null`/`undefined`/坏值都退回全局。
 * @param {unknown} trackPolicy
 * @param {unknown} globalPolicy
 * @returns {'all'|'highest'}
 */
export function policyOf(trackPolicy, globalPolicy) {
  const t = String(trackPolicy ?? '').toLowerCase();
  if (t === 'all' || t === 'highest') return t;
  const g = String(globalPolicy ?? '').toLowerCase();
  return g === 'highest' ? 'highest' : 'all';
}

/** 归一化单曲设置：只有这三个值，其它一律当「跟随全局」 */
export function normalizeTrackPolicy(raw) {
  const v = String(raw ?? '').toLowerCase();
  return v === 'all' || v === 'highest' ? v : null;
}

/**
 * 给人看的音质标签：`FLAC 16/44.1` / `MP3 320k` / `OGG`。
 *
 * 树里那一行空间很小，所以只写「格式 + 一个最有辨识度的数字」：
 * 无损写位深/采样率，有损写估算码率（四舍五入到 32k 一档，免得出 319k 这种噪音）。
 */
export function qualityLabel(info = {}) {
  const q = qualityOf(info);
  const fmt = (q.format || '').toUpperCase();
  if (!fmt) return '';
  if (q.lossless) {
    const bits = q.bits ? `${q.bits}` : '';
    const sr = q.sampleRate ? `${Math.round(q.sampleRate / 100) / 10}k` : '';
    const detail = bits && sr ? `${bits}/${sr}` : bits || sr;
    return detail ? `${fmt} ${detail}` : fmt;
  }
  if (q.bps > 0) {
    const kbps = Math.max(32, Math.round(q.bps / 32000) * 32);
    return `${fmt} ${kbps}k`;
  }
  return fmt;
}
