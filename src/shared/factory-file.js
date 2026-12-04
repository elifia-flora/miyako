/**
 * 默认值文件的读写（纯函数）。
 * 主进程负责碰磁盘；这里只解析、合并、再序列化，好让测试不用起 Electron。
 */
import { FACTORY_FIELDS, hasFactoryPath, isFactoryField } from './factory-catalog.js';

const MARK = 'export const FACTORY_DEFAULTS = ';

export const FACTORY_HEADER = `/**
 * 新安装、第一次打开时用的默认设置。
 * 打包进安装包的是这一份，不是某台电脑上已经改过的设置。
 * 手改这个对象即可。选项页末尾的按钮也会写回这里。
 * 必须是 JSON（不要注释、不要尾逗号），否则写回会停下来，避免盖掉手改。
 */
`;

export function parseFactorySource(text) {
  const i = String(text).indexOf(MARK);
  if (i < 0) throw new Error('missing FACTORY_DEFAULTS');
  const json = String(text).slice(i + MARK.length).trim().replace(/;\s*$/, '');
  const data = JSON.parse(json);
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('not an object');
  return data;
}

export function serializeFactory(data) {
  return `${FACTORY_HEADER}${MARK}${JSON.stringify(data, null, 2)};\n`;
}

/** 只合并对象。数组和标量整个换掉，避免把 sideInset 整段抹掉。 */
export function mergeFactory(base, patch) {
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return patch;
  const src = base && typeof base === 'object' && !Array.isArray(base) ? base : {};
  const out = { ...src };
  for (const [k, v] of Object.entries(patch)) {
    if (v && typeof v === 'object' && !Array.isArray(v)) out[k] = mergeFactory(out[k], v);
    else out[k] = v;
  }
  return out;
}

export function getFactoryPath(obj, id) {
  let cur = obj;
  for (const p of String(id).split('.')) {
    if (!cur || typeof cur !== 'object') return undefined;
    cur = cur[p];
  }
  return cur;
}

export function setFactoryPath(obj, id, value) {
  const parts = String(id).split('.');
  let cur = obj;
  for (let i = 0; i < parts.length - 1; i++) {
    const k = parts[i];
    if (!cur[k] || typeof cur[k] !== 'object' || Array.isArray(cur[k])) cur[k] = {};
    cur = cur[k];
  }
  cur[parts[parts.length - 1]] = value;
  return obj;
}

function canonical(v) {
  if (Array.isArray(v)) return v.map(canonical);
  if (v && typeof v === 'object') {
    const out = {};
    for (const k of Object.keys(v).sort()) out[k] = canonical(v[k]);
    return out;
  }
  return v ?? null;
}

/** 按对话框里的项目计：写了几项，以及值确实和文件里不同的那些。 */
export function diffFactoryPatch(current, patch) {
  const changes = [];
  let n = 0;
  for (const field of FACTORY_FIELDS) {
    if (!hasFactoryPath(patch, field.id)) continue;
    n += 1;
    const before = getFactoryPath(current, field.id);
    const after = getFactoryPath(patch, field.id);
    if (JSON.stringify(canonical(before)) === JSON.stringify(canonical(after))) continue;
    changes.push({
      id: field.id,
      before: before === undefined ? null : canonical(before),
      after: after === undefined ? null : canonical(after),
    });
  }
  return { n, changes };
}

/** 日志文件名按时间排。只留最近 keep 份，更早的名字交回去删。 */
export function pruneFactoryLogNames(names, keep = 10) {
  const sorted = [...names].filter((n) => typeof n === 'string' && n.endsWith('.json')).sort();
  const extra = Math.max(0, sorted.length - keep);
  return { keep: sorted.slice(extra), drop: sorted.slice(0, extra) };
}

/** 按勾选的 id，从当前配置里抽出要写入的那一块。不认识的 id 丢掉。 */
export function patchFromFields(ids, current) {
  const patch = {};
  const seen = [];
  for (const id of ids || []) {
    if (!isFactoryField(id)) continue;
    if (!hasFactoryPath(current, id)) continue;
    setFactoryPath(patch, id, getFactoryPath(current, id));
    seen.push(id);
  }
  return { patch, ids: seen };
}

export function knownFactoryIds() {
  return FACTORY_FIELDS.map((f) => f.id);
}
