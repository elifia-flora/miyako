/**
 * 把勾选的当前设置写回 src/shared/factory-defaults.js。
 * 只有开发树里找得到这份源码时才写得动。安装包里的那份已经打进包里，改不了。
 */
import fs from 'node:fs';
import path from 'node:path';
import { app } from 'electron';
import { mergeFactory, parseFactorySource, serializeFactory } from '../shared/factory-file.js';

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

let chain: Promise<unknown> = Promise.resolve();

function enqueue<T>(fn: () => T): Promise<T> {
  const run = chain.then(fn, fn);
  chain = run.then(
    () => undefined,
    () => undefined
  );
  return run;
}

export function patchFactoryFile(patch: unknown): Promise<{ ok: boolean; code?: string; n?: number; path?: string }> {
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
    const n = countLeaves(patch);
    if (!n) return { ok: false, code: 'empty' };
    const tmp = `${file}.tmp`;
    fs.writeFileSync(tmp, serializeFactory(next), 'utf8');
    fs.renameSync(tmp, file);
    return { ok: true, n, path: file };
  });
}

function countLeaves(v: unknown): number {
  if (!v || typeof v !== 'object' || Array.isArray(v)) return 1;
  let n = 0;
  for (const child of Object.values(v as Record<string, unknown>)) n += countLeaves(child);
  return n;
}
