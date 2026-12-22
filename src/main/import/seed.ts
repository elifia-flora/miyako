import fs from 'node:fs';
import path from 'node:path';
import type Database from 'better-sqlite3';
import { computeStartBars, parseMeter, tickToBarBeat } from '../../shared/barbeat.js';
import { normalizeLang } from '../../shared/lang.js';
import { planSeedIds } from '../../shared/seedid.js';
import type { VocabSet } from '../vocab/load';
import { setAudioPath } from '../ipc/audio';
import { ensureRecordingForTrack } from '../ipc/recording';
import { parsedFor } from '../ipc/analysis';
import { analysisIdFor, newTrackId } from '../db/ids';
import { writeFileAtomic } from '../atomic-write.js';
import { currentLibraryRoots, primeFileIndex } from './trackjson';
import { refreshRecordingPaths, restoreRecordingsFromJson } from './recording-restore';

export interface SeedResult {
  imported: string[];
  skipped: string[];
  /** 同标题撞车、被换了新 id 并写回的档案（文件名） */
  healed: string[];
  /** 本次从 JSON 的 recordings 整份重建了录音层的作品数（删库 / 换机器后第一次启动） */
  restored: number;
}

/**
 * 把新分配的 id 写回档案。
 *
 * **只加 `uuid`，不重建整份文档** —— 这是外部来源的档案，可能有本程序不认识的键
 * （或者已经过时的 schema 字段）。这里要做的是「钉住身份」，不是「规范化内容」；
 * 规范化由 `writeTrackJson` 在用户真正编辑时做。
 */
function stampUuid(dir: string, file: string, doc: any, uuid: string) {
  const next = { ...doc, uuid };
  writeFileAtomic(path.join(dir, file), JSON.stringify(next, null, 2) + '\n');
}

/* ==================== 启动索引（.seed-index） ==================== */

/**
 * 为什么需要这份索引（2026-12-06）：
 *
 * `data/tracks/*.json` 是作品层的源，启动时要把它们灌进库。但这意味着**每次启动**
 * 都要把每一份档案读出来、解析一遍，再看「库里有没有」—— 1 万份时实测：
 * 光读+解析 2.4 秒，每份一次 `prepare` + `SELECT` 又 1～2 秒，`boot()` 一共 5.4 秒。
 * 用户感知就是「打开软件要等七八秒」。
 *
 * 索引记的是「这份文件上次被读时是什么样」：`mtime + size` 当指纹。
 * 两个都没变、库里也已经有这个 id → **这次不读文件**，直接按缓存跳过。
 * 只要有任何一项对不上（改过、换过、少了 uuid），就照旧读文件，不做任何猜测。
 *
 * 放在 `data/.seed-index` 而不是 `data/tracks/` 里，是为了不被
 * `readdirSync().filter(endsWith('.json'))` 当成志愿档案读进来。
 */
const CACHE_NAME = '.seed-index';
const CACHE_VERSION = 1;

/** `[mtimeMs, size, uuid, parentId, audioPath]` */
type CacheRow = [number, number, string | null, string | null, string | null];

function readSeedCache(dir: string): Map<string, CacheRow> | null {
  const file = path.join(path.dirname(dir), CACHE_NAME);
  try {
    const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
    if (!raw || raw.v !== CACHE_VERSION || typeof raw.files !== 'object') return null;
    const out = new Map<string, CacheRow>();
    for (const [name, row] of Object.entries(raw.files as Record<string, unknown>)) {
      if (!Array.isArray(row) || row.length < 5) continue;
      const [mtime, size, uuid, parentId, audioPath] = row as any[];
      if (typeof mtime !== 'number' || typeof size !== 'number') continue;
      out.set(name, [
        mtime,
        size,
        typeof uuid === 'string' ? uuid : null,
        typeof parentId === 'string' ? parentId : null,
        typeof audioPath === 'string' ? audioPath : null,
      ]);
    }
    return out;
  } catch {
    // 没有索引 / 坏了 / 版本不对：当作没有，全部照旧解析
    return null;
  }
}

function writeSeedCache(dir: string, rows: Record<string, CacheRow>) {
  const file = path.join(path.dirname(dir), CACHE_NAME);
  try {
    writeFileAtomic(file, JSON.stringify({ v: CACHE_VERSION, files: rows }) + '\n');
  } catch {
    // 写不进去只是下次多解析一遍，不该拦住启动
  }
}

/** 一份档案在这次启动里需要知道的东西（没解析的档案 `doc` 为 null） */
type SeedEntry = {
  file: string;
  doc: any | null;
  title: string;
  uuid: string | null;
  parentId: string | null;
  /** 乐章序号（JSON 的 movementNo）；老档案没有 / 缓存命中时为 null，后面兜底回填 */
  movementNo: number | null;
  audioPath: string | null;
};

/**
 * data/tracks/*.json → 数据库。
 * 规范化后的 JSON 是源；这里只负责映射成行，不做语义判断（判断都在 tools/import.mjs 里做完了）。
 */
export function seedFromTracks(db: Database.Database, dataDir: string, vocab: VocabSet, force = false): SeedResult {
  const dir = path.join(dataDir, 'tracks');
  const result: SeedResult = { imported: [], skipped: [], healed: [], restored: 0 };
  if (!fs.existsSync(dir)) return result;

  /** 档案格式问题（写了已经被删掉的字段、段落缺 tick…）：不拦导入，但启动时要看得见 */
  const warns: string[] = [];

  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.json'));
  const now = Date.now();

  /**
   * 库里已经有哪些 id：一次查完全集，替掉「每份档案一次 prepare + SELECT」。
   * 1 万份时这是 1～2 秒的差别，而且是纯开销。
   */
  const known = new Set((db.prepare(`SELECT id FROM track`).all() as any[]).map((r) => r.id));

  // 空库（被删过）时索引不可信：它只记文件的 mtime/size，不知道库里有没有录音
  const cache = known.size ? readSeedCache(dir) : null;
  const fresh: Record<string, CacheRow> = {};
  const entries: SeedEntry[] = [];
  let dirty = !cache || cache.size !== files.length;

  const parseOne = (file: string): any | null => {
    try {
      return JSON.parse(fs.readFileSync(path.join(dir, file), 'utf8'));
    } catch {
      // 坏 JSON 不该让整个启动挂掉：其余档案照常导入，这一份在日志里留名
      console.warn(`[seed] ${file} 不是合法 JSON，跳过`);
      return null;
    }
  };

  for (const file of files) {
    const abs = path.join(dir, file);
    let st: fs.Stats;
    try {
      st = fs.statSync(abs);
    } catch {
      // 正在被改写 / 刚被删掉：这一轮不碰它，下次启动再说
      continue;
    }
    const mtime = Math.round(st.mtimeMs);
    const hit = cache?.get(file);
    const same = !!hit && hit[0] === mtime && hit[1] === st.size;

    /**
     * 快路径：指纹没变 + 库里已经有这个 id → 连文件都不读。
     * `force` 时不走这条（用户明确要求重建）。
     */
    if (!force && same && hit![2] && known.has(hit![2]!)) {
      entries.push({
        file,
        doc: null,
        title: '',
        uuid: hit![2],
        parentId: hit![3],
        movementNo: null,
        audioPath: hit![4],
      });
      fresh[file] = hit!;
      continue;
    }

    const doc = parseOne(file);
    if (!doc) continue;
    dirty = true;
    const uuid = typeof doc.uuid === 'string' && doc.uuid ? doc.uuid : null;
    const parentId = typeof doc.parentId === 'string' && doc.parentId ? doc.parentId : null;
    const movementRaw = Number(doc.movementNo);
    const movementNo = Number.isFinite(movementRaw) && movementRaw > 0 ? Math.round(movementRaw) : null;
    const audioPath = typeof doc.timeline?.audioPath === 'string' ? doc.timeline.audioPath : null;
    entries.push({
      file,
      doc,
      title: doc.title?.original ?? path.basename(file, '.json'),
      uuid,
      parentId,
      movementNo,
      audioPath,
    });
    fresh[file] = [mtime, st.size, uuid, parentId, audioPath];
  }

  /**
   * id 规划。只有「有老档案（没 uuid）」或「两个文件声明了同一个 uuid」时才需要看标题；
   * 其余情况 uuid 就是身份，规划和恒等映射等价 —— 这时不必让缓存命中的档案也解析一遍。
   */
  const uuidList = entries.map((e) => e.uuid).filter((u): u is string => !!u);
  const needPlan = entries.some((e) => !e.uuid) || new Set(uuidList).size !== uuidList.length;

  let plan: Map<string, { file: string; id: string; heal: boolean }>;
  if (needPlan) {
    // 很少有：既然要算标题，就必须把刚才跳过的档案补读回来，不能拿空标题去算
    for (const e of entries) {
      if (e.doc) continue;
      const doc = parseOne(e.file);
      if (!doc) continue;
      e.doc = doc;
      e.title = doc.title?.original ?? path.basename(e.file, '.json');
    }
    plan = new Map(
      planSeedIds(
        entries.map((e) => ({ file: e.file, uuid: e.uuid, title: e.title })),
        { mint: newTrackId }
      ).map((p) => [p.file, p])
    );
  } else {
    plan = new Map(entries.map((e) => [e.file, { file: e.file, id: e.uuid!, heal: false }]));
  }

  /* ---------------- 写库 ---------------- */

  // 语句只编译一次：以前每份档案都 prepare 六个语句，1 万份就是 6 万次编译
  const insTrack = db.prepare(`
    INSERT INTO track (id, parent_id, movement_no, title, title_lang, title_sort, composer, performer, album, genre, period,
                       composition_type, form,
                       duration_ms, file_path, file_hash, notes, extra, added_at, updated_at,
                       audio_policy)
    VALUES (@id, NULL, @movementNo, @title, @titleLang, @titleSort, @composer, @performer, @album, @genre, @period,
            @compositionType, @form,
            NULL, NULL, NULL, @notes, @extra, @now, @now,
            @audioPolicy)
  `);
  const insAnalysis = db.prepare(`
    INSERT INTO analysis (id, track_id, title, ppq, tempo_value, tempo_unit, meter_num, meter_den,
                          meter_note, audio_offset_ms, view_id, author, created_at, updated_at)
    VALUES (@id, @trackId, @title, @ppq, @bpm, @tempoUnit, @num, @den, @meterNote, @offset, 'roman', 'import', @now, @now)
  `);
  const insMarker = db.prepare(`
    INSERT INTO analysis_marker (id, analysis_id, tick, kind, label, num, den, bpm, key_name, start_bar, confidence, note, sort_order)
    VALUES (@id, @analysisId, @tick, @kind, @label, @num, @den, @bpm, @keyName, @startBar, @confidence, @note, @sortOrder)
  `);
  const insEvent = db.prepare(`
    INSERT INTO analysis_event (id, analysis_id, lane, tick, dur_ticks, text, confidence, parsed, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  const insTag = db.prepare(`INSERT OR IGNORE INTO track_tag (track_id, tag_id, weight) VALUES (?, ?, 1)`);
  const delMarkers = db.prepare(`DELETE FROM analysis_marker WHERE analysis_id = ?`);
  const delEvents = db.prepare(`DELETE FROM analysis_event WHERE analysis_id = ?`);
  const delAnalysis = db.prepare(`DELETE FROM analysis WHERE id = ?`);
  const delTags = db.prepare(`DELETE FROM track_tag WHERE track_id = ?`);
  const delTrack = db.prepare(`DELETE FROM track WHERE id = ?`);
  const curAudio = db.prepare(`SELECT file_path FROM track WHERE id = ?`);

  const applyEntry = (entry: SeedEntry) => {
    const { file, doc } = entry;
    if (!doc) return; // 缓存命中：库里已有，什么都不用写
    const { id: trackId, heal } = plan.get(file)!;
    const analysisId = analysisIdFor(trackId);
    if (heal) {
      // 同名撞车：这一份拿到了新身份，立刻写回文件，下次启动它就稳定了
      stampUuid(dir, file, doc, trackId);
      result.healed.push(file);
    }

    const exists = known.has(trackId);

    /**
     * 音频绑定也由 JSON 驱动：timeline.audioPath 变了就同步进库。
     * 只在文件真的存在时才写，避免把「换机器后的旧路径」当成有效绑定。
     */
    const audioPath = entry.audioPath;
    const syncAudio = () => {
      /**
       * schema v4：录音版本整份在 JSON 里。
       * - 库里一条都没有（删库 / 换机器）→ 按 JSON 重建，id、顺序、默认标记都保留；
       * - 库里已有 → 只把「重设媒体路径根后确实存在」的路径刷新回去，不覆盖用户的编辑。
       */
      const list = Array.isArray((doc as any).recordings) ? (doc as any).recordings : [];
      if (list.length) {
        const restCtx = { db, dataDir, roots: currentLibraryRoots() };
        if (restoreRecordingsFromJson(restCtx, trackId, list, audioPath)) {
          result.restored += 1;
          return;
        }
        refreshRecordingPaths(restCtx, trackId, list);
        return;
      }
      // 老档案（没有 recordings）：仍然只认 timeline.audioPath
      if (!audioPath || !fs.existsSync(audioPath)) return;
      const cur = curAudio.get(trackId) as any;
      if (cur?.file_path === audioPath) return;
      setAudioPath({ db, dataDir }, trackId, audioPath);
    };

    if (exists && !force) {
      syncAudio();
      result.skipped.push(file);
      return;
    }

    const ppq = doc.timeline?.ppq ?? 480;
    /**
     * 档案里没写拍号 = 未标注，不再补一个假的 4/4：
     * 渲染层没有 marker 时本来就按 4/4 画网格，补进库里却会让「未标注」永远消失。
     */
    const meter = doc.basic?.meter ? parseMeter(doc.basic.meter) : null;
    const bpm = doc.basic?.bpm ?? null;

    if (exists) {
      delMarkers.run(analysisId);
      delEvents.run(analysisId);
      delAnalysis.run(analysisId);
      delTags.run(trackId);
      delTrack.run(trackId);
    }

    insTrack.run({
      id: trackId,
      movementNo: entry.movementNo,
      title: entry.title,
      // 只收短代码（en / ja / zh…）。老档案写的是 "English" 这种全名，由 normalizeLang 认下来
      titleLang: normalizeLang(doc.title?.lang),
      titleSort: entry.title.toLowerCase(),
      composer: doc.credits?.composer ?? null,
      performer: doc.credits?.performer ?? null,
      album: doc.album ?? null,
      genre: doc.genre ?? null,
      // 体裁 / 曲式：存词表 id（symphony / sonata），显示名随界面语言变
      compositionType: doc.compositionType ?? null,
      form: doc.form ?? null,
      period: doc.period ?? null,
      // 单曲的音质策略（schema v4 之后的可选字段）：只有 all / highest 才认，其余当跟随全局
      audioPolicy:
        doc.audioPolicy === 'all' || doc.audioPolicy === 'highest' ? doc.audioPolicy : null,
      notes: doc.basic?.description ?? null,
      // extra 是「不配进列」的档案余量：副标题、别名、制作名单、外链、情绪标签
      extra: JSON.stringify({
        source: file,
        meterNote: doc.basic?.meterNote ?? null,
        // 标题模板的四个数据项：没有就不写，模板展开时会整段省略
        formNumber: doc.basic?.formNumber ?? null,
        opusNumber: doc.basic?.opusNumber ?? null,
        // subForm 是旧键：外部旧档案也认，读进来统一存成 subType
        subType: doc.basic?.subType ?? doc.basic?.subForm ?? null,
        tempoTerm: doc.basic?.tempoTerm ?? null,
        subtitle: doc.title?.subtitle ?? null,
        aliases: doc.title?.aliases ?? [],
        instrumentationAbstract: doc.instrumentation?.abstract ?? null,
        credits: doc.credits ?? null,
        links: doc.links ?? null,
        moods: doc.moods ?? [],
        ...(typeof doc.progress === 'string' && doc.progress.trim() ? { progress: doc.progress.trim() } : {}),
        // 封面 / 歌词：路径相对 data 目录，或者相对素材目录
        covers: doc.covers ?? null,
        lyrics: doc.lyrics ?? null,
        ...(doc.instrumental === true ? { instrumental: true } : {}),
      }),
      now,
    });

    insAnalysis.run({
      id: analysisId,
      trackId,
      title: entry.title,
      ppq,
      bpm,
      tempoUnit: doc.basic?.tempoUnit ?? null,
      num: meter?.num ?? null,
      den: meter?.den ?? null,
      // meterType 不再入库：单/复拍子是规则算出来的（shared/meter.js），不是档案内容
      meterNote: doc.basic?.meterNote ?? null,
      offset: doc.timeline?.audioOffsetMs ?? 0,
      now,
    });

    // 拍号 marker 只是换算的锚：未标注时就不写 —— 网格/播放会按 4/4 兜底。
    // 段落 startBar 仍按 4/4 折算（与界面在未标注时的表现一致）。
    const meterMarkers = computeStartBars([{ tick: 0, num: meter?.num ?? 4, den: meter?.den ?? 4 }], ppq);
    if (meter) {
      insMarker.run({
        id: `${analysisId}:meter:0`,
        analysisId,
        tick: 0,
        kind: 'meter',
        label: doc.basic?.meter ?? null,
        num: meter.num,
        den: meter.den,
        bpm: null,
        keyName: null,
        startBar: 1,
        confidence: 'confirmed',
        note: doc.basic?.meterNote ?? null,
        sortOrder: 0,
      });
    }

    /**
     * 段落只认 `tick`（schema v4）。
     *
     * `bar`（第几小节）完全能从 tick + 拍号链推出来，写进档案就是第二份真相：
     * 改拍号之后它立刻过期，而没人会记得同步。所以这里**不再用 bar 兜底** ——
     * 没有 tick 的段落直接跳过（并在控制台点名文件），
     * 让「写了小节数」这件事第一次就暴露，而不是悄悄生效。
     */
    for (const s of doc.timeline?.sections ?? []) {
      if (s.bar != null) {
        warns.push(`${file}: 段落还在写 "bar"（小节数），已忽略 —— 只认 tick`);
      }
      if (typeof s.tick !== 'number' || !Number.isFinite(s.tick)) {
        warns.push(`${file}: 有段落缺少 tick，已跳过（label=${JSON.stringify(s.label ?? null)}）`);
        continue;
      }
      const tick = s.tick;
      insMarker.run({
        id: `${analysisId}:section:${tick}`,
        analysisId,
        tick,
        kind: 'section',
        label: s.label ?? null,
        num: null,
        den: null,
        bpm: null,
        keyName: null,
        startBar: tickToBarBeat(meterMarkers, tick, ppq).bar,
        confidence: 'confirmed',
        note: null,
        sortOrder: 0,
      });
    }

    for (const k of doc.timeline?.keys ?? []) {
      insMarker.run({
        id: `${analysisId}:key:${k.tick}`,
        analysisId,
        tick: k.tick,
        kind: 'key',
        label: null,
        num: null,
        den: null,
        bpm: null,
        keyName: k.keyName ?? null,
        startBar: tickToBarBeat(meterMarkers, k.tick, ppq).bar,
        confidence: k.confidence ?? 'confirmed',
        note: k.note ?? null,
        sortOrder: 0,
      });
    }

    // 事件：JSON 里带了和弦/织体就一起入库，parsed 按当时生效的调性算好
    const keyList = (doc.timeline?.keys ?? [])
      .slice()
      .sort((a: any, b: any) => (a.tick ?? 0) - (b.tick ?? 0));
    const keyAt = (tick: number) => {
      let hit: string | null = null;
      for (const k of keyList) if ((k.tick ?? 0) <= tick) hit = k.keyName ?? null;
      return hit;
    };
    for (const ev of doc.events ?? []) {
      const tick = Math.round(ev.tick ?? 0);
      // 老档案里没写 lane 的事件：那时还没有字母和弦视图，按级数处理。
      // 字母和弦是后来才有的，且一定会自带 lane = 'chord'。
      const lane = ev.lane ?? 'degree';
      const text = String(ev.text ?? ev.chord ?? '');
      if (!text) continue;
      insEvent.run(
        `${analysisId}:${lane}:${tick}`,
        analysisId,
        lane,
        tick,
        Math.round(ev.durTicks ?? ev.dur_ticks ?? 480),
        text,
        ev.confidence ?? 'confirmed',
        parsedFor(lane, text, keyAt(tick)),
        now
      );
    }

    // 标签：先挂词表里能确认的，未命中的这里不猜
    for (const id of doc.instrumentIds ?? []) {
      if (vocab.byId.has(id)) insTag.run(trackId, id);
    }
    for (const t of doc.techniques ?? []) {
      if (vocab.byId.has(t.id)) insTag.run(trackId, t.id);
    }

    known.add(trackId);
    result.imported.push(file);
    syncAudio();
  };

  /**
   * 分块提交：以前每份档案一个事务（1 万份 = 1 万次 commit，WAL + FTS 触发器每次都刷盘），
   * 实测首次导入 24 秒里绝大部分耗在这。现在每 200 份一次。
   * 不一次性包完是因为中途异常时，已提交的那几批还能留下来，下次接着补。
   */
  const BATCH = 200;
  const toWrite = entries.filter((e) => e.doc);
  for (let i = 0; i < toWrite.length; i += BATCH) {
    const slice = toWrite.slice(i, i + BATCH);
    db.transaction(() => {
      for (const e of slice) applyEntry(e);
    })();
  }

  /**
   * 乐章的 parent_id 在全部 track 落库后再设：避免「子文件先于母文件」触发外键，
   * 也兜住母作品缺失（坏 JSON 被跳过）的情况——父不在就不挂，宁可为独立作品。
   */
  const setParent = db.prepare(`UPDATE track SET parent_id = ? WHERE id = ?`);
  const parentExists = db.prepare(`SELECT 1 FROM track WHERE id = ? AND deleted_at IS NULL`);
  for (const entry of entries) {
    if (!entry.parentId) continue;
    const { id: trackId } = plan.get(entry.file)!;
    if (parentExists.get(entry.parentId)) setParent.run(entry.parentId, trackId);
  }

  /**
   * 老档案没写 `movementNo`：按它们挂上母作品后的当时顺序（added_at, seq）补 1..N，
   * 与迁移 016 的回填口径一致，升级 / 删库重建都不会改变已经看到的乐章顺序。
   */
  db.prepare(`
    UPDATE track
       SET movement_no = (
             SELECT COUNT(*) FROM track x
              WHERE x.parent_id = track.parent_id AND x.deleted_at IS NULL
                AND (x.added_at < track.added_at OR (x.added_at = track.added_at AND x.seq <= track.seq))
           )
     WHERE parent_id IS NOT NULL AND movement_no IS NULL
  `).run();

  backfillRecordings(db, dataDir);

  /**
   * 把这一遍读到的档案直接交给索引缓存。
   *
   * `syncMissingTrackJson`（boot 里紧接着的一步）要一份「uuid ↔ 文件名」索引，
   * 它自己会把同一个目录**再读一遍**。224 份时约 50ms，按每首 0.24ms 线性涨，
   * 曲库上千首就是半秒级的纯重复 IO。
   *
   * 只交盘上确实如此的映射：撞车补写过 uuid 的那几份用新 id，其余用它原来的 uuid
   * （没有 uuid 的老档案照旧不登记，和 `indexOf()` 的规则保持一致）。
   */
  const healed = new Set(result.healed);
  primeFileIndex(
    dir,
    entries.map((e) => ({
      file: e.file,
      uuid: healed.has(e.file) ? plan.get(e.file)!.id : e.uuid,
    }))
  );

  // 索引只在真的有变化时重写：1 万份约 600KB，每次启动都写是没必要的 IO
  if (dirty) {
    for (const file of healed) {
      const row = fresh[file];
      if (row) row[2] = plan.get(file)!.id; // 补写过 uuid：盘上确实变了
    }
    writeSeedCache(dir, fresh);
  }

  for (const w of warns) console.warn(`[seed] ${w}`);
  return result;
}

/**
 * 补齐「有音源、却没有录音版本行」的作品。
 *
 * 为什么会有这种半截状态：录音版本是后来的迁移才有的表，而导入器一直只把路径写在
 * 作品层（`track.file_path`）。列表树的「可展开音源」只认 `recording` 行，于是一批
 * 明明绑了音频的老档案在列表里没有展开箭头 —— 点开详情才会被 `ensureRecordingForTrack`
 * 顺手补一条，所以表现成「有的曲目有、有的没有」，看起来像随机 bug。
 *
 * 放在启动时做一次，而不是让列表接口边读边写：list 是只读语义，300 行里逐行 probe
 * 会把首屏拖慢；而这里只有**确实缺行**的才跑，正常情况下一条都没有（一次 SQL 就结束）。
 */
export function backfillRecordings(db: Database.Database, dataDir: string): number {
  let missing: { id: string }[] = [];
  try {
    missing = db
      .prepare(
        `SELECT t.id FROM track t
          WHERE t.deleted_at IS NULL
            AND t.file_path IS NOT NULL AND t.file_path <> ''
            AND NOT EXISTS (
              SELECT 1 FROM recording r WHERE r.track_id = t.id AND r.deleted_at IS NULL
            )`
      )
      .all() as { id: string }[];
  } catch {
    // 老库还没跑完迁移（没有 recording 表）：留给迁移之后那一次启动
    return 0;
  }
  if (!missing.length) return 0;

  let made = 0;
  for (const row of missing) {
    // ensure 自己会判断文件还在不在：换机器后失效的旧路径就此跳过，不会造出假音源
    if (ensureRecordingForTrack({ db, dataDir }, row.id)) made++;
  }
  if (made) console.log(`[seed] 补齐录音版本 ${made} 首（原来只有作品级音频路径）`);
  return made;
}

