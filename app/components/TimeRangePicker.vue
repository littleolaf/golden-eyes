<!-- 文件功能：中文图表与历史的快捷日期范围选择；原位切换筛选条件，不重建图表或页面。 -->
<script setup lang="ts">
import type { HistoryPreset } from '../../shared/types'
defineProps<{ custom?: boolean }>()
const model = defineModel<HistoryPreset | 'custom'>({ required: true })
const options: { value: HistoryPreset; label: string }[] = [
  { value: 'week', label: '七天' },
  { value: 'month', label: '一个月' },
  { value: 'year', label: '一年' },
  { value: 'threeYears', label: '三年' },
  { value: 'fiveYears', label: '五年' },
  { value: 'all', label: '全部' },
]
</script>
<template>
  <div class="range-picker" role="group" aria-label="选择时间范围">
    <button
      v-for="option in options"
      :key="option.value"
      type="button"
      :aria-pressed="model === option.value"
      :class="{ selected: model === option.value }"
      @click="model = option.value"
    >
      {{ option.label }}
    </button>
    <button
      v-if="custom"
      type="button"
      :aria-pressed="model === 'custom'"
      :class="{ selected: model === 'custom' }"
      @click="model = 'custom'"
    >
      自定义
    </button>
  </div>
</template>
