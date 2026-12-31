<script setup lang="ts">
/**
 * 详情面板头部：完成度、附注、时期、流派、专辑、所属作品、别名、情绪。
 * 标题 <h2> 单独在 DetailTitle 里；这里是其余元信息行。
 */
import { inject } from 'vue';
import { locale, t } from '../i18n';
import { moodLabel } from '../vocabLabels';
import { DETAIL_EDIT, DETAIL_SECTIONS } from '../composables/detailContext';
import ProgressMark from './ProgressMark.vue';

defineProps<{
  detail: any;
  periodText: string;
  genreText: string;
  workText: string;
  movementNoWarn: boolean;
}>();

const emit = defineEmits<{
  'save-progress': [id: string, value: any];
}>();

const sections = inject(DETAIL_SECTIONS)!;
const { showSection } = sections;
const {
  editField,
  editDraft,
  editSaving,
  editInputEl,
  startEdit,
  onFieldKey,
  onFieldInput,
  onFieldCaret,
  applyFieldSug,
  fieldSug,
  fieldSugOpen,
  fieldSugActive,
  commitOnEnter,
  cancelEdit,
  commitOnBlur,
} = inject(DETAIL_EDIT)!;
</script>

<template>
  <div class="d-head-meta">
          <div v-if="showSection('progress')" class="d-progress">
            <span class="k">{{ t('detail.progress') }}</span>
            <ProgressMark :value="detail.progress ?? null" @save="emit('save-progress', detail.id, $event)" />
          </div>
          <p v-if="showSection('subtitle')" class="subtitle" :class="{ empty: !detail.subtitle }">
            <input
              v-if="editField === 'subtitle'"
              ref="editInputEl"
              v-model="editDraft"
              class="edit-input"
              :placeholder="t('detail.editSubtitle')"
              :disabled="editSaving"
              @dblclick.stop
              @keydown.stop
              @keydown.enter.prevent="commitOnEnter"
              @keydown.esc.prevent="cancelEdit"
              @blur="commitOnBlur"
            />
            <span
              v-else
              class="editable"
              :title="t('detail.editSubtitle')"
              @dblclick.stop="startEdit('subtitle')"
              >{{ detail.subtitle || t('detail.subtitle') }}</span
            >
          </p>
          <!-- 时期 / 流派 / 专辑：和专辑序号一样是「键：值」。空的写「未标注」，不要把键名再当值 -->
          <p class="d-kv" :class="{ empty: !periodText }">
            <span class="k">{{ t('dim.period') }}</span>
            <span class="d-kv-v">
              <input
                v-if="editField === 'period'"
                ref="editInputEl"
                v-model="editDraft"
                class="edit-input"
                :placeholder="t('detail.editPeriod')"
                :disabled="editSaving"
                @dblclick.stop
                @keydown.stop
                @keydown.enter.prevent="commitOnEnter"
                @keydown.esc.prevent="cancelEdit"
                @blur="commitOnBlur"
              />
              <span
                v-else
                class="editable"
                :title="t('detail.editPeriod')"
                @dblclick.stop="startEdit('period')"
                >{{ periodText || t('detail.none') }}</span
              >
            </span>
          </p>
          <!-- 流派：与时期并列，但它是「写法与来源」，与历史分期不是一回事 -->
          <div class="d-kv d-genre" :class="{ empty: !genreText }">
            <span class="k">{{ t('dim.genre') }}</span>
            <div class="d-kv-v">
              <input
                v-if="editField === 'genre'"
                ref="editInputEl"
                v-model="editDraft"
                class="edit-input"
                :placeholder="t('detail.editGenre')"
                :disabled="editSaving"
                @dblclick.stop
                @keydown.stop
                @keydown="onFieldKey"
                @input="onFieldInput"
                @blur="commitOnBlur"
              />
              <span
                v-else
                class="editable"
                :title="t('detail.editGenre')"
                @dblclick.stop="startEdit('genre')"
                >{{ genreText || t('detail.none') }}</span
              >
              <ul v-if="editField === 'genre' && fieldSugOpen" class="field-sug">
                <li
                  v-for="(s, i) in fieldSug"
                  :key="s.id"
                  :class="{ on: i === fieldSugActive }"
                  @mousemove="fieldSugActive = i"
                  @mousedown.prevent="applyFieldSug(s)"
                >
                  <span>{{ locale === 'en' ? s.name : s.display || s.name }}</span>
                  <em>{{ t('sug.how.' + s.how) }}</em>
                </li>
              </ul>
            </div>
          </div>
          <!-- 专辑：自由文本，不进词表 -->
          <p class="d-kv" :class="{ empty: !detail.album }">
            <span class="k">{{ t('detail.album') }}</span>
            <span class="d-kv-v">
              <input
                v-if="editField === 'album'"
                ref="editInputEl"
                v-model="editDraft"
                class="edit-input"
                :placeholder="t('detail.editAlbum')"
                :disabled="editSaving"
                @dblclick.stop
                @keydown.stop
                @keydown.enter.prevent="commitOnEnter"
                @keydown.esc.prevent="cancelEdit"
                @blur="commitOnBlur"
              />
              <span
                v-else
                class="editable"
                :title="t('detail.editAlbum')"
                @dblclick.stop="startEdit('album')"
                >{{ detail.album || t('detail.none') }}</span
              >
            </span>
          </p>
          <!-- 专辑序号：这张专辑里第几首。专辑是自由文本，序号是它内部的顺序 -->
          <p class="d-kv d-album-no" :class="{ empty: detail.albumTrackNo == null }">
            <span class="k">{{ t('detail.albumNo') }}</span>
            <span class="d-kv-v">
              <input
                v-if="editField === 'albumNo'"
                ref="editInputEl"
                v-model="editDraft"
                class="edit-input num"
                type="number"
                min="1"
                step="1"
                :placeholder="t('detail.editAlbumNo')"
                :disabled="editSaving"
                @dblclick.stop
                @keydown.stop
                @keydown.enter.prevent="commitOnEnter"
                @keydown.esc.prevent="cancelEdit"
                @blur="commitOnBlur"
              />
              <span
                v-else
                class="editable"
                :title="t('detail.editAlbumNo')"
                @dblclick.stop="startEdit('albumNo')"
                >{{ detail.albumTrackNo == null ? t('detail.none') : t('detail.albumNoValue', { n: detail.albumTrackNo }) }}</span
              >
            </span>
          </p>
          <!-- 所属作品 / 乐章序号：只给乐章看。所属作品给人看标题、底层存 parentId；
               乐章序号按正整数排序，标题里的手写序数和它对不上时标橙色。 -->
          <template v-if="detail.parentId">
            <p class="d-kv d-work" :class="{ empty: !workText }">
              <span class="k">{{ t('detail.work') }}</span>
              <span class="d-kv-v">
                <input
                  v-if="editField === 'work'"
                  ref="editInputEl"
                  v-model="editDraft"
                  class="edit-input"
                  :placeholder="t('detail.editWork')"
                  :disabled="editSaving"
                  @dblclick.stop
                  @keydown.stop
                  @keydown="onFieldKey"
                  @input="onFieldInput"
                  @click="onFieldCaret"
                  @blur="commitOnBlur"
                />
                <span
                  v-else
                  class="editable"
                  :title="t('detail.editWork')"
                  @dblclick.stop="startEdit('work')"
                  >{{ workText || t('detail.none') }}</span
                >
                <ul v-if="editField === 'work' && fieldSugOpen" class="field-sug work-sug">
                  <li
                    v-for="(s, i) in fieldSug"
                    :key="s.id"
                    :class="{ on: i === fieldSugActive }"
                    @mousemove="fieldSugActive = i"
                    @mousedown.prevent="applyFieldSug(s)"
                  >
                    <span class="sug-name">{{ s.name }}</span>
                  </li>
                </ul>
              </span>
            </p>
            <p class="d-kv d-movement-no" :class="{ empty: detail.movementNo == null }">
              <span class="k">{{ t('detail.movementNo') }}</span>
              <span class="d-kv-v">
                <input
                  v-if="editField === 'movementNo'"
                  ref="editInputEl"
                  v-model="editDraft"
                  class="edit-input num"
                  type="number"
                  min="1"
                  step="1"
                  :placeholder="t('detail.editMovementNo')"
                  :disabled="editSaving"
                  @dblclick.stop
                  @keydown.stop
                  @keydown.enter.prevent="commitOnEnter"
                  @keydown.esc.prevent="cancelEdit"
                  @blur="commitOnBlur"
                />
                <span
                  v-else
                  class="editable"
                  :class="{ warn: movementNoWarn }"
                  :title="movementNoWarn ? t('detail.movementNoMismatch') : t('detail.editMovementNo')"
                  @dblclick.stop="startEdit('movementNo')"
                  >{{ detail.movementNo == null ? t('detail.none') : t('detail.movementNoValue', { n: detail.movementNo }) }}</span
                >
              </span>
            </p>
          </template>
          <!-- 歌词挪到「音源与录音版本」区块的图片绑定下方 ——
               连接、绑定这一类「把外部文件接进来」的动作集中在一处，
               不用在面板上下两头来回找。 -->
          <!-- 别名只加一个冒号，词与词之间维持原来的「/」分隔。键的颜色和专辑序号同一档 -->
          <p v-if="showSection('aliases')" class="d-kv alias-line" :class="{ empty: !detail.aliases?.length }">
            <span class="k">{{ t('detail.alias') }}</span>
            <span class="d-kv-v">
              <input
                v-if="editField === 'aliases'"
                ref="editInputEl"
                v-model="editDraft"
                class="edit-input"
                :placeholder="t('detail.editAliases')"
                :disabled="editSaving"
                @dblclick.stop
                @keydown.stop
                @keydown.enter.prevent="commitOnEnter"
                @keydown.esc.prevent="cancelEdit"
                @blur="commitOnBlur"
              />
              <span
                v-else
                class="editable"
                :title="t('detail.editAliases')"
                @dblclick.stop="startEdit('aliases')"
                >{{ detail.aliases?.length ? detail.aliases.join(' / ') : t('detail.none') }}</span
              >
            </span>
          </p>
          <div
            v-if="showSection('moods')"
            class="moods"
            :class="{ empty: !detail.moods?.length }"
            :title="t('detail.editMoods')"
            @dblclick.stop="startEdit('moods')"
          >
            <input
              v-if="editField === 'moods'"
              ref="editInputEl"
              v-model="editDraft"
              class="edit-input"
              :placeholder="t('detail.editMoods')"
              :disabled="editSaving"
              @dblclick.stop
              @keydown.stop
              @keydown="onFieldKey"
              @input="onFieldInput"
              @blur="commitOnBlur"
            />
            <ul v-if="editField === 'moods' && fieldSugOpen" class="field-sug">
              <li
                v-for="(s, i) in fieldSug"
                :key="s.id"
                :class="{ on: i === fieldSugActive }"
                @mousemove="fieldSugActive = i"
                @mousedown.prevent="applyFieldSug(s)"
              >
                <span>{{ locale === 'en' ? s.name : s.display || s.name }}</span>
                <em>{{ t('sug.how.' + s.how) }}</em>
              </li>
            </ul>
            <template v-if="editField !== 'moods'">
              <span v-for="m in detail.moods" :key="m" class="mood">{{ moodLabel(m, locale) }}</span>
              <span v-if="!detail.moods?.length" class="editable">{{ t('dim.mood') }}</span>
            </template>
          </div>
          </div>
</template>

<style scoped>
.d-head-meta p { margin: 0; font-size: calc(11px * var(--pf, 1)); }
.d-progress {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-top: 8px;
  font-size: calc(12.5px * var(--pf, 1));
}
.d-progress .k { color: var(--text-dim); flex: none; }
.d-head-meta .subtitle {
  margin: 0 0 4px; font-size: calc(11px * var(--pf, 1)); color: var(--text-dim); line-height: 1.45;
}
/* 标题下这几行都是「键：值」。键用同一档暗色（--text-faint），别名以前单独写成 --text-dim，深色里会比专辑序号亮一截。 */
.d-head-meta .d-kv {
  color: var(--text-faint);
  font-size: calc(11px * var(--pf, 1));
  margin: 0 0 2px;
  display: flex;
  align-items: baseline;
  gap: 5px;
}
.d-head-meta .d-kv > .k { color: var(--text-faint); flex: none; }
.d-head-meta .d-kv-v { position: relative; flex: 1; min-width: 0; overflow-wrap: anywhere; }
.d-head-meta .alias-line { margin-top: 2px; }
.d-album-no .edit-input { width: 58px; height: 18px; padding: 0 4px; font-size: calc(11px * var(--pf, 1)); }
.d-movement-no .edit-input { width: 58px; height: 18px; padding: 0 4px; font-size: calc(11px * var(--pf, 1)); }
/* 所属作品：作品标题可能比专辑名长，补全框封在 320px 以内，别把详情栏撑开 */
.work-sug { min-width: 200px; max-width: 320px; }
.work-sug li { display: block; }
/* 乐章序号与标题里手写的「第X乐章」对不上时：橙色警示（沿用项目已有的 --warn） */
.d-movement-no .editable.warn { color: var(--warn); }
.editable { border-radius: 2px; cursor: text; }
.editable:hover {
  background: color-mix(in srgb, var(--accent) 14%, transparent);
  box-shadow: inset 0 -1px 0 var(--accent);
}
.empty .editable,
.editable.empty { color: var(--text-faint); }
.k::after { content: '：'; color: var(--text-faint); }
html[lang='en'] .k::after { content: ': '; }
.edit-input {
  width: 100%; min-width: 0;
  font: inherit; font-size: calc(11.5px * var(--pf, 1)); line-height: 1.45;
  color: var(--text); background: var(--surface-2);
  border: 1px solid var(--accent); border-radius: 2px;
  padding: 1px 4px; outline: none;
}
.moods { display: flex; flex-wrap: wrap; gap: 4px; margin-top: 6px; position: relative; }
.moods > .edit-input { flex: 1 1 auto; width: auto; }
.moods.empty .editable { font-size: calc(10.5px * var(--pf, 1)); }
.mood {
  font-size: calc(10px * var(--pf, 1)); color: var(--text-dim);
  border: 1px solid var(--line); border-radius: 9px;
  padding: 0 6px; line-height: 15px;
}
.field-sug {
  position: absolute; z-index: 40; top: 100%; left: 0;
  margin: 2px 0 0; padding: 3px; list-style: none;
  min-width: 168px; max-width: 260px; max-height: 208px; overflow: auto;
  background: var(--surface); border: 1px solid var(--line-strong);
  border-radius: 4px; box-shadow: var(--shadow);
  cursor: default;
}
.field-sug li {
  display: flex; justify-content: space-between; align-items: baseline; gap: 10px;
  padding: 3px 6px; border-radius: 3px; cursor: pointer;
  font-size: calc(11.5px * var(--pf, 1)); color: var(--text); line-height: 1.5;
}
.field-sug li.on { background: var(--sel-bg); }
.field-sug em { color: var(--text-faint); font-style: normal; font-size: calc(10px * var(--pf, 1)); }
</style>
