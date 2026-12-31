import test from 'node:test';
import assert from 'node:assert/strict';
import {
  DEFAULT_INTERVAL_MIN,
  EventBatcher,
  MAX_INTERVAL_MIN,
  MIN_INTERVAL_MIN,
  MONITOR_STATUS,
  STABILITY,
  StabilityTracker,
  clampIntervalMin,
  deriveStatus,
  mediaClass,
  stabilityPlan,
  dirIdFor,
  dupKeyFor,
  findDirByPath,
  foldCaseFor,
  formatIntervalMin,
  intervalMs,
  isDupIgnored,
  monitorPathKey,
  normalizeMonitorConfig,
  normalizeMonitorDir,
  normalizeStatus,
  parseIntervalMin,
  statusTone,
  withIgnoredDup,
} from '../src/shared/monitor.js';

/* ---------------- 间隔 ---------------- */

test('间隔只保留一位小数，越界夹回去', () => {
  assert.equal(clampIntervalMin(30), 30);
  assert.equal(clampIntervalMin(0.34), 0.3);
  assert.equal(clampIntervalMin(30.16), 30.2);
  // 0.15 这种正好压在进位边界上的，四舍五入结果怎么都行，只要求是一位小数
  assert.equal(String(clampIntervalMin(0.15)).length <= 4, true);
  assert.equal(clampIntervalMin(0.01), MIN_INTERVAL_MIN);
  assert.equal(clampIntervalMin(99_999), MAX_INTERVAL_MIN);
});

test('间隔：坏值退回默认，不抛异常（config.json 是能手改的）', () => {
  for (const v of [undefined, null, '', 'abc', 0, -5, Number.NaN, {}, [], true]) {
    assert.equal(clampIntervalMin(v), DEFAULT_INTERVAL_MIN, JSON.stringify(v));
  }
});

test('间隔：逗号当小数点是中文输入法的常态', () => {
  assert.equal(clampIntervalMin('7,5'), 7.5);
  assert.equal(clampIntervalMin(' 12.25 '), 12.3);
});

test('输入框解析：空 / 乱敲返回 null（调用方保留原值），合法就夹', () => {
  assert.equal(parseIntervalMin(''), null);
  assert.equal(parseIntervalMin('   '), null);
  assert.equal(parseIntervalMin('三十'), null);
  assert.equal(parseIntervalMin('0'), null);
  assert.equal(parseIntervalMin('0.5'), 0.5);
  assert.equal(parseIntervalMin('9999'), MAX_INTERVAL_MIN);
});

test('显示永远一位小数，毫秒换算有下限', () => {
  assert.equal(formatIntervalMin(30), '30.0');
  assert.equal(formatIntervalMin(0.5), '0.5');
  assert.equal(formatIntervalMin('junk'), '30.0');
  assert.equal(intervalMs(0.1), 6000);
  assert.equal(intervalMs(1.5), 90_000);
  // 上下限夹完之后不许出现 0 或负数
  assert.equal(intervalMs(-1), intervalMs(DEFAULT_INTERVAL_MIN));
});

/* ---------------- 路径 ---------------- */

test('路径判等：反斜杠、重复斜杠、末尾斜杠都算同一个', () => {
  const opt = { foldCase: true };
  const key = monitorPathKey('K:\\Pictures\\Music', opt);
  assert.equal(monitorPathKey('K:/Pictures/Music/', opt), key);
  assert.equal(monitorPathKey('k:/pictures/music', opt), key);
  assert.equal(monitorPathKey('K://Pictures//Music', opt), key);
  // POSIX 风格根目录不能被压成空串
  assert.equal(monitorPathKey('/'), '/');
});

test('区分大小写的平台不折大小写（访达所在的磁盘可能是区分的）', () => {
  assert.equal(foldCaseFor('win32'), true);
  assert.equal(foldCaseFor('darwin'), false);
  const a = monitorPathKey('/Users/me/Music');
  const b = monitorPathKey('/Users/me/music');
  assert.notEqual(a, b);
  assert.equal(monitorPathKey('/Users/me/music', { foldCase: true }), a.toLowerCase());
});

test('目录 id 由路径派生：同一路径永远同一个 id，不同路径不同', () => {
  const a = dirIdFor('K:\\Music', { foldCase: true });
  const b = dirIdFor('k:/music/', { foldCase: true });
  const c = dirIdFor('K:\\Other', { foldCase: true });
  assert.equal(a, b);
  assert.notEqual(a, c);
  assert.match(a, /^d[0-9a-f]{8}$/);
});

/* ---------------- 配置归一 ---------------- */

test('单条目录：路径原样保留，缺省值按需求给', () => {
  const dir = normalizeMonitorDir({ path: '  K:\\Music\\我的收藏  ' });
  assert.equal(dir.path, 'K:\\Music\\我的收藏');
  assert.equal(dir.enabled, true);
  assert.equal(dir.intervalMin, DEFAULT_INTERVAL_MIN);
  assert.equal(dir.scanOnStart, true);
  assert.deepEqual(dir.ignoredDup, []);
  assert.equal(dir.id, dirIdFor('K:\\Music\\我的收藏'));
});

test('单条目录：空路径 / 非对象直接丢掉', () => {
  for (const raw of [undefined, null, {}, { path: '' }, { path: '   ' }, 'C:/x', 42]) {
    assert.equal(normalizeMonitorDir(raw), null, JSON.stringify(raw));
  }
});

test('单条目录：坏字段单独退回默认，不影响其它字段', () => {
  const dir = normalizeMonitorDir({
    id: ' keep-me ',
    path: '/music',
    enabled: 'yes',
    intervalMin: 'abc',
    scanOnStart: 0,
    ignoredDup: ['h1|/a', 'h1|/a', '', 3, null],
  });
  assert.equal(dir.id, 'keep-me');
  assert.equal(dir.enabled, true);
  assert.equal(dir.intervalMin, DEFAULT_INTERVAL_MIN);
  assert.equal(dir.scanOnStart, true);
  assert.deepEqual(dir.ignoredDup, ['h1|/a']);
});

test('整段配置：同一路径只留第一条，重复的计数报出去', () => {
  const got = normalizeMonitorConfig(
    {
      dirs: [
        { path: 'K:\\Music' },
        { path: 'k:/music/' },
        { path: 'K:\\Other', enabled: false },
        { path: '' },
        'junk',
      ],
    },
    { foldCase: true }
  );
  assert.equal(got.dirs.length, 2);
  assert.equal(got.dirs[1].enabled, false);
  // 第二条重复 + 一条空路径 + 一条 junk
  assert.equal(got.dropped, 3);
});

test('整段配置：裸数组也认，缺失时给空表', () => {
  assert.equal(normalizeMonitorConfig([{ path: 'C:/a' }]).dirs.length, 1);
  for (const v of [undefined, null, {}, { dirs: null }, 'oops']) {
    assert.deepEqual(normalizeMonitorConfig(v).dirs, []);
  }
});

test('按路径找目录：命中即返回，找不到给 null', () => {
  const dirs = [{ id: 'd1', path: 'K:\\Music' }];
  assert.equal(findDirByPath(dirs, 'k:/music/', { foldCase: true })?.id, 'd1');
  assert.equal(findDirByPath(dirs, 'K:\\Movies', { foldCase: true }), null);
  assert.equal(findDirByPath(null, 'K:\\Music'), null);
});

/* ---------------- 不再提醒 ---------------- */

test('忽略键同时看哈希与路径：同样的字节放在两个地方是两件事', () => {
  const opt = { foldCase: true };
  const a = dupKeyFor('abc', 'K:\\A.flac', opt);
  const b = dupKeyFor('abc', 'K:\\B.flac', opt);
  assert.notEqual(a, b);
  assert.equal(dupKeyFor('abc', 'k:/a.flac', opt), a);
  assert.equal(dupKeyFor('', 'K:\\A.flac'), '');
});

test('忽略键追加去重，且不改原对象', () => {
  const dir = { ignoredDup: ['h|/a'] };
  const next = withIgnoredDup(dir, 'h|/b');
  assert.deepEqual(next, ['h|/a', 'h|/b']);
  assert.deepEqual(dir.ignoredDup, ['h|/a']);
  assert.deepEqual(withIgnoredDup(dir, 'h|/a'), ['h|/a']);
  assert.deepEqual(withIgnoredDup(dir, ''), ['h|/a']);
  assert.deepEqual(withIgnoredDup({}, 'h|/c'), ['h|/c']);
  assert.equal(isDupIgnored(dir, 'h|/a'), true);
  assert.equal(isDupIgnored(dir, 'h|/z'), false);
  assert.equal(isDupIgnored(null, 'h|/a'), false);
});

/* ---------------- 事件防抖 ---------------- */

test('同一个路径的多次事件合并成一次，安静下来才算完', () => {
  const b = new EventBatcher({ quietMs: 400, maxWaitMs: 2000 });
  b.push('/m/a.flac', 1000);
  assert.equal(b.isReady('/m/a.flac', 1200), false);
  b.push('/m/a.flac', 1300); // 复制大文件：事件还在来，计时往后推
  assert.equal(b.isReady('/m/a.flac', 1600), false);
  assert.equal(b.isReady('/m/a.flac', 1700), true);
  assert.deepEqual(b.take(1700), ['/m/a.flac']);
  assert.equal(b.size, 0);
});

test('不同路径各自计时，互不推迟', () => {
  const b = new EventBatcher({ quietMs: 400, maxWaitMs: 2000 });
  b.push('/m/a.flac', 0);
  b.push('/m/b.flac', 300);
  assert.deepEqual(b.take(450), ['/m/a.flac']);
  assert.equal(b.size, 1);
  assert.deepEqual(b.take(800), ['/m/b.flac']);
});

test('一直响的路径由 maxWaitMs 兜底，不会永远等下去', () => {
  const b = new EventBatcher({ quietMs: 400, maxWaitMs: 2000 });
  for (let t = 0; t <= 2400; t += 100) b.push('/m/stream.flac', t);
  // 最后一次是 2400，安静到 2800 才该处理；但第一条事件已经过了 maxWait
  assert.deepEqual(b.take(2400), ['/m/stream.flac']);
});

test('下一次醒来时间取两者较小的那个；表空时为 null（不许空转定时器）', () => {
  const b = new EventBatcher({ quietMs: 400, maxWaitMs: 2000 });
  assert.equal(b.nextDueAt(), null);
  b.push('/m/a.flac', 1000);
  assert.equal(b.nextDueAt(), 1400);
  b.push('/m/a.flac', 1800);
  assert.equal(b.nextDueAt(), 2200);
  b.take(2200);
  assert.equal(b.nextDueAt(), null);
});

test('空 key 不记账，clear 清干净', () => {
  const b = new EventBatcher();
  b.push('', 1);
  b.push(null, 1);
  assert.equal(b.size, 0);
  b.push('/m/a', 1);
  b.clear();
  assert.equal(b.size, 0);
});

/* ---------------- 写入完成判定 ---------------- */

test('连续三次读到同样的字节数才算写完', () => {
  const t = new StabilityTracker({ samples: 3, intervalMs: 300, timeoutMs: 5000 });
  assert.equal(t.feed({ size: 100, mtimeMs: 1, at: 0 }), STABILITY.START);
  assert.equal(t.feed({ size: 100, mtimeMs: 1, at: 300 }), STABILITY.WAITING);
  assert.equal(t.feed({ size: 100, mtimeMs: 1, at: 600 }), STABILITY.STABLE);
});

test('还在变长的文件会把窗口重置，不会提前判完', () => {
  const t = new StabilityTracker({ samples: 3, intervalMs: 300, timeoutMs: 5000 });
  t.feed({ size: 100, mtimeMs: 1, at: 0 });
  assert.equal(t.feed({ size: 200, mtimeMs: 2, at: 300 }), STABILITY.CHANGED);
  assert.equal(t.feed({ size: 200, mtimeMs: 2, at: 600 }), STABILITY.WAITING);
  assert.equal(t.feed({ size: 200, mtimeMs: 2, at: 900 }), STABILITY.STABLE);
});

test('大小一样但修改时间变了（原地改写）也当还在写', () => {
  const t = new StabilityTracker({ samples: 3, intervalMs: 300, timeoutMs: 5000 });
  t.feed({ size: 100, mtimeMs: 1, at: 0 });
  t.feed({ size: 100, mtimeMs: 1, at: 300 });
  assert.equal(t.feed({ size: 100, mtimeMs: 9, at: 600 }), STABILITY.CHANGED);
});

test('采样次数够了但总时长不够，仍然要等（不是纯靠次数）', () => {
  const t = new StabilityTracker({ samples: 3, intervalMs: 300, timeoutMs: 5000 });
  t.feed({ size: 1, mtimeMs: 1, at: 0 });
  assert.equal(t.feed({ size: 1, mtimeMs: 1, at: 10 }), STABILITY.WAITING);
  assert.equal(t.feed({ size: 1, mtimeMs: 1, at: 20 }), STABILITY.WAITING);
  assert.equal(t.feed({ size: 1, mtimeMs: 1, at: 600 }), STABILITY.STABLE);
});

test('一直不稳定的文件到点报超时，不无限重试', () => {
  const t = new StabilityTracker({ samples: 3, intervalMs: 300, timeoutMs: 2000 });
  t.feed({ size: 1, mtimeMs: 1, at: 0 });
  assert.equal(t.feed({ size: 2, mtimeMs: 2, at: 500 }), STABILITY.CHANGED);
  assert.equal(t.feed({ size: 3, mtimeMs: 3, at: 2200 }), STABILITY.TIMEOUT);
});

/* ---------------- 状态 ---------------- */

test('状态优先级：坏掉的先说，暂停与在扫分开', () => {
  assert.equal(deriveStatus({ exists: true, denied: false, failed: false, enabled: true, scanning: false, lastScanAt: null }), MONITOR_STATUS.WAITING);
  assert.equal(deriveStatus({ exists: true, denied: false, failed: false, enabled: true, scanning: false, lastScanAt: 1 }), MONITOR_STATUS.WATCHING);
  assert.equal(deriveStatus({ exists: true, denied: false, failed: false, enabled: true, scanning: true, lastScanAt: 1 }), MONITOR_STATUS.SCANNING);
  assert.equal(deriveStatus({ exists: true, denied: false, failed: false, enabled: false, scanning: false, lastScanAt: 1 }), MONITOR_STATUS.PAUSED);
  assert.equal(deriveStatus({ exists: false, denied: false, failed: true, enabled: true, scanning: false, lastScanAt: 1 }), MONITOR_STATUS.MISSING);
  assert.equal(deriveStatus({ exists: true, denied: true, failed: false, enabled: true, scanning: false, lastScanAt: 1 }), MONITOR_STATUS.DENIED);
  assert.equal(deriveStatus({ exists: true, denied: false, failed: true, enabled: true, scanning: false, lastScanAt: 1 }), MONITOR_STATUS.FAILED);
});

test('状态配色：绿 / 橙 / 红三档，认不出来按橙', () => {
  assert.equal(statusTone(MONITOR_STATUS.WATCHING), 'ok');
  for (const s of [MONITOR_STATUS.PAUSED, MONITOR_STATUS.WAITING, MONITOR_STATUS.SCANNING]) {
    assert.equal(statusTone(s), 'warn', s);
  }
  for (const s of [MONITOR_STATUS.MISSING, MONITOR_STATUS.DENIED, MONITOR_STATUS.FAILED]) {
    assert.equal(statusTone(s), 'bad', s);
  }
  assert.equal(statusTone('whatever'), 'warn');
  assert.equal(normalizeStatus('whatever'), MONITOR_STATUS.WAITING);
  assert.equal(normalizeStatus(MONITOR_STATUS.PAUSED), MONITOR_STATUS.PAUSED);
});

test('采样计划：小文件快采、大文件慢采，判据仍是三次一致', () => {
  const small = stabilityPlan({ sizeBytes: 2 * 1024 * 1024 });
  const big = stabilityPlan({ sizeBytes: 80 * 1024 * 1024 });
  assert.equal(small.samples, 3);
  assert.equal(big.samples, 3);
  // 2MB 的 mp3 在 SSD 上读完是毫秒级，再等 300ms 纯属浪费
  assert.ok(small.intervalMs < big.intervalMs);
  assert.equal(small.intervalMs, 120);
  assert.equal(big.intervalMs, 300);
  // 超时按体积放大，但有下限，不能小到把正常复制判死
  assert.ok(big.timeoutMs > small.timeoutMs);
  assert.equal(small.timeoutMs, 15_000);
});

test('采样计划：慢盘整体放宽，但不会无限放大', () => {
  const hdd = stabilityPlan({ sizeBytes: 2 * 1024 * 1024, slowMedia: true });
  const ssd = stabilityPlan({ sizeBytes: 2 * 1024 * 1024 });
  assert.ok(hdd.intervalMs > ssd.intervalMs);
  // 上限 400ms：再宽就等于「靠固定延迟猜」，与 RULES §43 冲突
  const huge = stabilityPlan({ sizeBytes: 400 * 1024 * 1024, slowMedia: true });
  assert.ok(huge.intervalMs <= 400);
  assert.ok(huge.timeoutMs <= 120_000);
});

test('采样计划：坏输入按「最小文件」处理，不抛异常', () => {
  for (const v of [undefined, null, {}, { sizeBytes: -5 }, { sizeBytes: 'abc' }]) {
    const plan = stabilityPlan(v);
    assert.equal(plan.samples, 3);
    assert.ok(plan.intervalMs > 0 && plan.intervalMs <= 400);
    assert.ok(plan.timeoutMs >= 15_000);
  }
});

test('盘速分档：只有实测吞吐说话，未知一律当正常', () => {
  assert.equal(mediaClass(0), 'unknown');
  assert.equal(mediaClass(undefined), 'unknown');
  assert.equal(mediaClass(NaN), 'unknown');
  assert.equal(mediaClass(50 * 1024 * 1024), 'slow');
  assert.equal(mediaClass(150 * 1024 * 1024), 'normal');
  assert.equal(mediaClass(400 * 1024 * 1024), 'fast');
});
