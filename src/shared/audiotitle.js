/**
 * 导入时的标题合成。
 *
 * 背景（2026-12-11 用户实测提出）：列表里**没有表演者列**，所以「艺术家」只能出现在标题里。
 * 而同一首 flac 与 mp3 一旦一个走标签、一个退回文件名，标题就会一个带前缀、一个不带 ——
 * 看起来像两条不同的曲，搜「北村友香」也只能搜到其中一条。
 *
 * 规则（确定性、优先保住人名）：
 *   1. 有 ARTIST → 标题以 `艺术家 - 曲名` 呈现（曲名自己的标签优先，其次文件名）
 *   2. 标签里没有 ARTIST，但文件名本身就是 `艺术家 - 曲名` → 用文件名（不丢前缀）
 *   3. 都没有 → 曲名（文件名去扩展名）
 *
 * 为什么不用「重名就加 (1)」：库里允许重名，唯一性只落在 JSON 文件名上，而那里用的是
 * 稳定的 id 尾段。`(1)` 按插入顺序编号，插一首同名的就会让后面一串文件集体改名。
 */

const GENERIC_ARTISTS = new Set(['various artists', 'various', 'unknown', 'unknown artist', '未知艺术家']);

function clean(v) {
  return String(v ?? '')
    .replace(/\0/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

function fold(s) {
  return s.toLowerCase();
}

/**
 * @param {{ tagTitle?: string, tagArtist?: string, fileBase?: string, untitled?: string }} input
 * @returns {string}
 */
export function composeTitle(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const tag = clean(src.tagTitle);
  const artist = clean(src.tagArtist);
  const file = clean(src.fileBase);
  const untitled = clean(src.untitled);

  const generic = !artist || GENERIC_ARTISTS.has(fold(artist));
  // `标签没艺术家` 时，文件名里的「A - B」就是唯一的人名来源，不能因为标签有 TITLE 就丢掉
  const fileHasPrefix = / - /.test(file);

  if (!generic) {
    const name = tag || (fileHasPrefix ? afterArtistPrefix(file) : file);
    if (!name) return artist;
    // 已经带了这个前缀（标签自己写成 `A - B` 的情况）就不要重复叠加
    if (fold(name).startsWith(fold(artist))) return name;
    return `${artist} - ${name}`;
  }

  if (tag) {
    /**
     * 标签是干净的曲名、文件名却带 `艺术家 - ` 前缀 → 把人名搬到前面。
     *
     * 只取最后一个 ` - ` 之前的整段（`夜莺唱片 - 某作 - 曲名` → `夜莺唱片 - 某作`），
     * 并且要求这一段「像人名」：`01 - 曲名` 这种序号前缀搬过来只是噪音。
     */
    if (fileHasPrefix) {
      const prefix = artistPrefixOf(file);
      if (prefix && isNameLike(prefix)) {
        if (fold(tag).startsWith(fold(prefix))) return tag;
        return `${prefix} - ${tag}`;
      }
    }
    if (fileHasPrefix && fold(file).endsWith(fold(tag))) return file;
    return tag;
  }
  return file || untitled;
}

/** 文件名里 ` - ` 之前的部分；没有分隔符返回空串 */
export function artistPrefixOf(fileBase) {
  const s = clean(fileBase);
  const i = s.lastIndexOf(' - ');
  return i > 0 ? s.slice(0, i).trim() : '';
}

/** 「像人名」：至少有一个字母或汉字（纯数字 / 纯符号 / `CD1` 都不算） */
function isNameLike(s) {
  return /[^\d\s.\-_()[\]【】]/.test(s);
}

/**
 * 从 `艺术家 - 曲名` 里取出曲名部分。
 *
 * 用**最后一个** ` - ` 分割：人名里也可能有 ` - `（`AC/DC - Live - Thunderstruck` 少见，
 * 但 `夜莺唱片 - 某某 - 曲名` 常见），最后一个分隔符之后才是曲名。
 */
export function afterArtistPrefix(fileBase) {
  const s = clean(fileBase);
  const i = s.lastIndexOf(' - ');
  if (i < 0) return s;
  const tail = s.slice(i + 3).trim();
  return tail || s;
}

/**
 * 标签 → 要写进库的字段。
 *
 * 只在**库里的字段为空**时才是有意义的建议值；调用方（导入器）负责「不覆盖已有值」。
 * `performer` 是搜索覆盖的字段，所以即使标题没带前缀，搜人名也能搜到 —— 这一层是
 * 标题规则之外的保险，不是重复。
 */
export function fieldsFromTags(tags) {
  const std = tags?.standard ?? {};
  const artist = clean(std.artist);
  const album = clean(std.album);
  const composer = clean(std.composer);
  const year = clean(std.date).slice(0, 4);
  return {
    performer: GENERIC_ARTISTS.has(fold(artist)) ? '' : artist,
    album,
    composer,
    year: /^\d{4}$/.test(year) ? Number(year) : null,
  };
}
