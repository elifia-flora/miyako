import test from 'node:test';
import assert from 'node:assert/strict';
import { FACTORY_DEFAULTS } from '../src/shared/factory-defaults.js';
import { FACTORY_FIELDS, hasFactoryPath } from '../src/shared/factory-catalog.js';
import {
  mergeFactory,
  parseFactorySource,
  patchFromFields,
  serializeFactory,
} from '../src/shared/factory-file.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const file = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'src', 'shared', 'factory-defaults.js');

test('默认值文件能原样解析，每一项都能点到', () => {
  const parsed = parseFactorySource(fs.readFileSync(file, 'utf8'));
  assert.deepEqual(parsed, FACTORY_DEFAULTS);
  for (const field of FACTORY_FIELDS) {
    assert.equal(hasFactoryPath(parsed, field.id), true, field.id);
  }
});

test('只合并勾选的那几项，旁边的数还在', () => {
  const { patch, ids } = patchFromFields(['sideInset.light.l', 'zoom', 'nope'], {
    sideInset: { light: { l: 30, r: 12 }, dark: { l: 36, r: 12 } },
    zoom: 1.2,
  });
  assert.deepEqual(ids, ['sideInset.light.l', 'zoom']);
  const next = mergeFactory(FACTORY_DEFAULTS, patch);
  assert.equal(next.sideInset.light.l, 30);
  assert.equal(next.sideInset.light.r, 12);
  assert.equal(next.sideInset.dark.l, 36);
  assert.equal(next.zoom, 1.2);
  assert.equal(next.font, FACTORY_DEFAULTS.font);
});

test('写回去再读，对象不变', () => {
  const again = parseFactorySource(serializeFactory(FACTORY_DEFAULTS));
  assert.deepEqual(again, FACTORY_DEFAULTS);
});
