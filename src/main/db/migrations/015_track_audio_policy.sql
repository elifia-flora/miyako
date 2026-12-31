-- 每首曲目的音质保留策略。
--
-- NULL = 跟随全局（config.json 的 audioImport.policy）
-- 'all' / 'highest' = 这一首自己说了算
--
-- 为什么不做成布尔：布尔表达不了「跟随全局」。用户改了全局之后，每一首都卡在旧值上，
-- 而「新导入的曲子该按哪种策略」本来就没有逐首重设的理由。
ALTER TABLE track ADD COLUMN audio_policy TEXT;
