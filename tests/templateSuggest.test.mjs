import test from 'node:test';
import assert from 'node:assert/strict';
import { applyVariable, caretToken, suggestVariables } from '../src/shared/templateSuggest.js';

/**
 * 2026-12-13 起采纳的写法是 `%{Name}`；旧写法 `%Name}` 仍能作为**输入**被识别，
 * 但补全不再产出它。下面两组用例都守着这条边界。
 */

test('caretToken：% 之后就是变量名草稿，替换范围从 % 起', () => {
  assert.deepEqual(caretToken('%c', 2), { start: 0, end: 2, query: 'c', percent: true });
  assert.deepEqual(caretToken('第二乐章 %Sub', 9), { start: 5, end: 9, query: 'Sub', percent: true });
  // 变量名里允许空格（`%{Number of the form}`）
  assert.deepEqual(caretToken('x %Number of', 12), { start: 2, end: 12, query: 'Number of', percent: true });
});

test('caretToken：新语法 `%{` 的开括号不算进草稿', () => {
  assert.deepEqual(caretToken('%{', 2), { start: 0, end: 2, query: '', percent: true });
  assert.deepEqual(caretToken('%{Com', 5), { start: 0, end: 5, query: 'Com', percent: true });
  assert.deepEqual(caretToken('%{Composer}', 12), null);
});

test('caretToken：没有 % 时只认光标前那一串字母 / 汉字', () => {
  assert.deepEqual(caretToken('Cp', 2), { start: 0, end: 2, query: 'Cp', percent: false });
  assert.deepEqual(caretToken('前奏 c', 4), { start: 3, end: 4, query: 'c', percent: false });
  // 汉字也算「词」：打「作」要能想到 `%{Composer}`（详见下一条）
  assert.deepEqual(caretToken('第二乐章 - 柔板', 9), { start: 7, end: 9, query: '柔板', percent: false });
  assert.equal(caretToken('', 0), null);
});

test('caretToken：`}` 收尾后不再补；百分号紧贴数字时不当变量', () => {
  assert.equal(caretToken('%Composer}', 10), null);
  assert.equal(caretToken('前奏 50%', 7), null);
  assert.equal(caretToken('%', 1)?.query, '');
});

test('caretToken：草稿超过 64 字就不补（防止「% 后面跟一整天」弹满候选）', () => {
  const ok = `%${'x'.repeat(64)}`;
  assert.equal(caretToken(ok, ok.length)?.query.length, 64);
  const tooLong = `%${'x'.repeat(65)}`;
  assert.equal(caretToken(tooLong, tooLong.length), null);
  // 开括号不算进这 64 位，所以 `%{` + 64 字仍然给
  const braced = `%{${'x'.repeat(64)}`;
  assert.equal(caretToken(braced, braced.length)?.query.length, 64);
});

test('suggestVariables：`c` / `Cp` / `%c` / `%{C` 都能想到 %{Composer}', () => {
  for (const s of ['c', 'Cp', '%c', '%Cp', '%{C', '%{Com', 'composer', '作']) {
    const list = suggestVariables(s, s.length);
    assert.ok(
      list.some((x) => x.insert === '%{Composer}'),
      `${s} → ${JSON.stringify(list.map((x) => x.insert))}`
    );
  }
});

test('suggestVariables：词首缩写与子序列各自成立，且前缀排在子序列之前', () => {
  assert.equal(suggestVariables('notf', 4)[0].insert, '%{Number of the form}');
  const list = suggestVariables('c', 1);
  assert.equal(list[0].insert, '%{Composer}');
  assert.ok(list.length <= 6);
});

test('suggestVariables：只打了个 % 或 %{ 时列出全部变量', () => {
  for (const [s, caret] of [['%', 1], ['%{', 2]]) {
    const list = suggestVariables(s, caret, 20);
    assert.equal(list.length, 8, s);
    assert.equal(list[0].insert, '%{Composer}');
    assert.ok(list.every((x) => x.start === 0 && x.end === caret && x.percent === true));
  }
});

test('suggestVariables：认不出的词一个都不给（不瞎猜）', () => {
  assert.deepEqual(suggestVariables('zzz', 3), []);
  assert.deepEqual(suggestVariables('Cmaj7', 5), []);
});

test('applyVariable：替换草稿段并给出新光标，已打的 % 与 { 都不会重复', () => {
  const hit = suggestVariables('%c', 2).find((x) => x.insert === '%{Composer}');
  assert.deepEqual(applyVariable('%c', hit), { text: '%{Composer}', caret: 11 });
  const braced = suggestVariables('%{Com', 5).find((x) => x.insert === '%{Composer}');
  assert.deepEqual(applyVariable('%{Com', braced), { text: '%{Composer}', caret: 11 });
  const bare = suggestVariables('a c', 3).find((x) => x.insert === '%{Composer}');
  assert.deepEqual(applyVariable('a c', bare), { text: 'a %{Composer}', caret: 13 });
});
