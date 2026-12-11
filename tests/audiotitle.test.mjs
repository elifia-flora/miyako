import assert from 'node:assert/strict';
import test from 'node:test';

import { afterArtistPrefix, composeTitle, fieldsFromTags } from '../src/shared/audiotitle.js';

test('标题合成：标签有 ARTIST 就加前缀', () => {
  assert.equal(
    composeTitle({ tagTitle: 'Darkeater Midir', tagArtist: '北村友香', fileBase: 'Darkeater Midir' }),
    '北村友香 - Darkeater Midir'
  );
  // 两个文件（一个按标签、一个按文件名）最终应得到同一个标题
  assert.equal(
    composeTitle({ tagTitle: 'Darkeater Midir', tagArtist: '北村友香', fileBase: '北村友香 - Darkeater Midir' }),
    '北村友香 - Darkeater Midir'
  );
});

test('标题合成：标签已经带前缀就不再叠加', () => {
  assert.equal(
    composeTitle({ tagTitle: '北村友香 - Darkeater Midir', tagArtist: '北村友香' }),
    '北村友香 - Darkeater Midir'
  );
});

test('标题合成：没有 ARTIST 但文件名带前缀时，用文件名保住人名', () => {
  assert.equal(
    composeTitle({ tagTitle: 'Darkeater Midir', tagArtist: '', fileBase: '北村友香 - Darkeater Midir' }),
    '北村友香 - Darkeater Midir'
  );
  // 标签曲名和文件名对不上（比如 remaster），以标签为准，但前缀仍然要保住
  assert.equal(
    composeTitle({ tagTitle: 'Darkeater Midir (Remaster)', tagArtist: '', fileBase: '北村友香 - Darkeater Midir' }),
    '北村友香 - Darkeater Midir (Remaster)'
  );
});

test('标题合成：没有标签就用文件名；空输入回退 untitled', () => {
  assert.equal(composeTitle({ fileBase: '青令韵 马儿 - 第5题' }), '青令韵 马儿 - 第5题');
  assert.equal(composeTitle({ fileBase: '', untitled: '未命名作品' }), '未命名作品');
  assert.equal(composeTitle({}), '');
});

test('标题合成：Various Artists 这类泛称不当人名', () => {
  assert.equal(composeTitle({ tagTitle: '曲名', tagArtist: 'Various Artists' }), '曲名');
  assert.equal(composeTitle({ tagTitle: '曲名', tagArtist: 'Unknown Artist' }), '曲名');
});

test('曲名提取：用最后一个 ` - ` 分割', () => {
  assert.equal(afterArtistPrefix('北村友香 - Darkeater Midir'), 'Darkeater Midir');
  assert.equal(afterArtistPrefix('夜莺唱片 - 某作 - 曲名'), '曲名');
  assert.equal(afterArtistPrefix('没有分隔符'), '没有分隔符');
});

test('标签字段：ARTIST/ALBUM/COMPOSER/年份各归各位', () => {
  const f = fieldsFromTags({
    standard: { artist: '北村友香', album: 'Dark Souls 3 OST', composer: '北村友香', date: '2016-03-24' },
  });
  assert.deepEqual(f, { performer: '北村友香', album: 'Dark Souls 3 OST', composer: '北村友香', year: 2016 });
  assert.deepEqual(fieldsFromTags(null), { performer: '', album: '', composer: '', year: null });
  assert.equal(fieldsFromTags({ standard: { artist: 'Various Artists' } }).performer, '');
});
