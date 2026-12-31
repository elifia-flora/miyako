<script setup lang="ts">
/**
 * 详情面板「时间轴 · 段落」小节：逐段列小节号 / 段落名 / 时间 / 调性，双击跳到该段。
 */
import { inject } from 'vue';
import { t } from '../i18n';
import { DETAIL_SECTIONS } from '../composables/detailContext';
import BarBeatText from './BarBeatText.vue';

defineProps<{
  rows: any[];
  keyText: (k: any) => string;
  formatMs: (ms: number) => string;
}>();

const emit = defineEmits<{
  seek: [section: any];
}>();

const sections = inject(DETAIL_SECTIONS)!;
</script>

<template>
  <div data-module="timeline"  v-if="sections.showSection('timeline') && rows.length" class="d-sec">
    <div class="d-h">{{ t('detail.timeline') }}</div>
    <table class="sections">
      <thead>
        <tr><th class="num">#</th><th>{{ t('detail.colSection') }}</th><th class="num w-time">{{ t('detail.colTime') }}</th><th>{{ t('detail.key') }}</th></tr>
      </thead>
      <tbody>
        <tr
          v-for="(s, i) in rows"
          :key="s.id"
          class="sec-row"
          :title="t('detail.seekHint')"
          @dblclick="emit('seek', s)"
        >
          <td class="num faint">{{ i + 1 }}</td>
          <td>{{ s.label }}</td>
          <!-- 时间：小节.拍.十六分.tick。不补 0，靠每段固定宽度的格子右对齐，
               这样点号永远落在同一列（Cubase 的观感）；毫秒留在悬停提示里。
               播放条主时间用同一个 BarBeatText，两处不许各写一套。 -->
          <td class="num dim" :title="formatMs(s.time)">
            <BarBeatText :pos="s.pos" />
          </td>
          <td :class="{ dim: s.key && s.key.confidence !== 'confirmed' }">{{ keyText(s.key) }}</td>
        </tr>
      </tbody>
    </table>
  </div>
</template>

<style scoped>
.d-sec { padding: 10px 14px; border-bottom: 1px solid var(--line); }
.d-h {
  font-size: calc(10px * var(--pf, 1)); letter-spacing: 0.08em; text-transform: uppercase;
  color: var(--text-faint); margin-bottom: 7px;
}
.sections { width: 100%; border-collapse: collapse; font-size: calc(10.5px * var(--pf, 1)); table-layout: fixed; }
.sections th {
  text-align: left; font-weight: 400; color: var(--text-faint);
  padding: 3px 4px; border-bottom: 1px solid var(--line);
}
.sections th:nth-child(1) { width: 22px; }
.sections th:nth-child(2) { width: 92px; }
.sections th:nth-child(3) { width: 62px; }
.sections td {
  padding: 3px 4px; border-bottom: 1px solid color-mix(in srgb, var(--line) 55%, transparent);
  white-space: nowrap; overflow: hidden; text-overflow: ellipsis;
}
/* 段落表的时间列：14ch ≈ 69px，留到 92px 够 4 位小节号 + 内边距 */
.sections th.w-time { width: 92px; }
/* 双击跳到该段：只加可点的光标提示，不做按钮样式（表格里加按钮太吵） */
.sections .sec-row:hover td { background: color-mix(in srgb, var(--sel-bg) 60%, transparent); }
</style>
