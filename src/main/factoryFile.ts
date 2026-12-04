/**
 * 把勾选的当前设置写回 src/shared/factory-defaults.js。
 * 只有开发树里找得到这份源码时才写得动。安装包里的那份已经打进包里，改不了。
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { mergeFactory, parseFactorySource, serializeFactory, diffFactoryPatch, pruneFactoryLogNames } from '../shared/factory-file.js';

export function factorySourcePath(): string | null {
  const candidates = [
    path.join(process.cwd(), 'src', 'shared', 'factory-defaults.js'),
    path.join(app.getAppPath(), 'src', 'shared', 'factory-defaults.js'),
  ];
  for (const p of candidates) {
    try {
      if (fs.existsSync(p)) return p;
    } catch {
      /* 下一条 */
    }
  }
  return null;
}

const LOG_KEEP = 10;

export function factoryLogDir(): string {
  return path.join(app.getPath('userData'), 'factory-logs');
}

function logStamp(at: Date): string {
  const p = (n: number) => String(n).padStart(2, '0');
  return `${at.getFullYear()}${p(at.getMonth() + 1)}${p(at.getDate())}-${p(at.getHours())}${p(at.getMinutes())}${p(at.getSeconds())}-${String(at.getMilliseconds()).padStart(3, '0')}`;
}

function appendFactoryLog(entry: { at: string; n: number; changes: unknown[] }) {
  const dir = factoryLogDir();
  fs.mkdirSync(dir, { recursive: true });
  const name = `${logStamp(new Date(entry.at))}.json`;
  fs.writeFileSync(path.join(dir, name), JSON.stringify(entry, null, 2), 'utf8');
  const { drop } = pruneFactoryLogNames(fs.readdirSync(dir), LOG_KEEP);
  for (const old of drop) {
    try {
      fs.unlinkSync(path.join(dir, old));
    } catch {
      /* 删不掉就留着，下次再试 */
    }
  }
}

export function listFactoryLogs(): { file: string; at: string; changes: unknown[] }[] {
  const dir = factoryLogDir();
  let names: string[] = [];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const { keep } = pruneFactoryLogNames(names, LOG_KEEP);
  const out: { file: string; at: string; changes: unknown[] }[] = [];
  for (const file of [...keep].reverse()) {
    try {
      const raw = JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
      if (!raw || !Array.isArray(raw.changes)) continue;
      out.push({ file, at: typeof raw.at === 'string' ? raw.at : file, changes: raw.changes });
    } catch {
      /* 坏文件跳过 */
    }
  }
  return out;
}

let chain: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => T): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export function patchFactoryFile(patch: unknown): Promise<{ ok: boolean; code?: string; n?: number; changes?: { id: string; before: unknown; after: unknown }[]; path?: string }> {
  return enqueue(() => {
    const file = factorySourcePath();
    if (!file) return { ok: false, code: 'packaged' };
    let current: any;
    try {
      current = parseFactorySource(fs.readFileSync(file, 'utf8'));
    } catch {
      return { ok: false, code: 'badfile', path: file };
    }
    if (!patch || typeof patch !== 'object' || Array.isArray(patch)) return { ok: false, code: 'empty' };
    const next = mergeFactory(current, patch);
    const { n, changes } = diffFactoryPatch(current, patch);
    if (!n) return { ok: false, code: 'empty' };
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, serializeFactory(next), 'utf8');
    fs.renameSync(tmp, file);
    if (changes.length) {
      appendFactoryLog({ at: new Date().toISOString(), n, changes });
    }
    return { ok: true, n, changes, path: file };
  });
}
