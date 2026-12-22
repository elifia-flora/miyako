-- 016 · 2026-12-23：乐章的显式序号（排序不用再靠添加顺序）
--
-- 以前乐章在列表里的顺序由 `added_at, seq` 决定，界面上没有能改的字段。
-- 现在每个乐章有自己的正整数序号，可空（旧档案 / 未写时由 seed 兜底），
-- 作品下的乐章按 `movement_no` 升序显示，同号再按添加顺序兜底。
--
-- 回填：已有乐章按它们当时的显示顺序（同一个 parent 下 `added_at, seq`）写成 1..N，
-- 所以升级后看到的顺序不变，只是从「隐式位置」变成「显式可编辑」。
ALTER TABLE track ADD COLUMN movement_no INTEGER;

UPDATE track
   SET movement_no = (
         SELECT rn FROM (
           SELECT id, ROW_NUMBER() OVER (PARTITION BY parent_id ORDER BY added_at, seq) AS rn
             FROM track
            WHERE parent_id IS NOT NULL
         ) x
          WHERE x.id = track.id
       )
 WHERE parent_id IS NOT NULL;
