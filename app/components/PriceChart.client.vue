<!-- 文件功能：按需客户端渲染双价格走势；只加载折线图模块，采用中文图例、北京时间刻度和图表无障碍说明。 -->
<script setup lang="ts">
import { use } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import { GridComponent, TooltipComponent, LegendComponent, AriaComponent } from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import 'echarts/i18n/langZH'
import VChart from 'vue-echarts'
import type { EChartsOption } from 'echarts'
import type { GoldQuote } from '../../shared/types'
import { formatTime, formatPrice, productName } from '../../shared/format'
import { PRODUCT_CODE } from '../../shared/types'
use([LineChart, GridComponent, TooltipComponent, LegendComponent, AriaComponent, CanvasRenderer])
const props = defineProps<{ rows: GoldQuote[] }>()
const dark = useState<boolean>('theme-dark', () => false)
const option = computed<EChartsOption>(() => {
  const colors = {
    buy: dark.value ? '#D8C295' : '#8C6B2F',
    redeem: dark.value ? '#9EBCE2' : '#566E92',
    text: dark.value ? '#A7B0BD' : '#5D6878',
    line: dark.value ? '#3A4350' : '#DDE2E9',
  }
  return {
    animation: !matchMedia('(prefers-reduced-motion: reduce)').matches,
    textStyle: { fontFamily: 'Noto Sans SC', color: colors.text },
    aria: {
      enabled: true,
      label: {
        description: `${productName(props.rows[0]?.product ?? PRODUCT_CODE)}买入价与赎回价走势。单位元每克，时间为北京时间。详细数据见历史记录。`,
      },
    },
    legend: {
      bottom: 0,
      icon: 'roundRect',
      itemWidth: 16,
      itemHeight: 3,
      itemGap: 28,
      textStyle: { color: colors.text },
    },
    grid: { top: 24, right: 12, bottom: 64, left: 60 },
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (params) => {
        const items = Array.isArray(params) ? params : [params]
        const first = items[0]
        const timestamp = Array.isArray(first?.value) ? Number(first.value[0]) : NaN
        if (!Number.isFinite(timestamp)) return ''
        return [
          formatTime(new Date(timestamp).toISOString()),
          ...items.map((item) => {
            const value = Array.isArray(item.value) ? Number(item.value[1]) : Number(item.value)
            const name = item.seriesName === '买入价' ? '买入价' : '赎回价'
            return `${name}：${value.toFixed(2)} 元/克`
          }),
        ].join('<br>')
      },
      axisPointer: {
        label: {
          formatter: (params) => formatTime(new Date(Number(params.value)).toISOString(), true),
        },
      },
    },
    xAxis: {
      type: 'time',
      axisLine: { lineStyle: { color: colors.line } },
      axisTick: { show: false },
      axisLabel: {
        color: colors.text,
        hideOverlap: true,
        formatter: (value: number) => formatTime(new Date(value).toISOString(), true),
      },
      splitLine: { show: false },
    },
    yAxis: {
      type: 'value',
      scale: true,
      splitNumber: 4,
      name: '元/克',
      nameTextStyle: { color: colors.text },
      axisLabel: { color: colors.text, formatter: (value: number) => value.toFixed(2) },
      splitLine: { lineStyle: { color: colors.line, type: 'dashed' } },
    },
    series: [
      {
        name: '买入价',
        type: 'line',
        data: props.rows.map((row) => [Date.parse(row.collectedAt), row.buyPriceCents / 100]),
        showSymbol: props.rows.length < 3,
        symbolSize: 6,
        smooth: false,
        lineStyle: { width: 2, color: colors.buy },
        itemStyle: { color: colors.buy },
      },
      {
        name: '赎回价',
        type: 'line',
        data: props.rows.map((row) => [Date.parse(row.collectedAt), row.redeemPriceCents / 100]),
        showSymbol: props.rows.length < 3,
        symbolSize: 6,
        smooth: false,
        lineStyle: { width: 2, color: colors.redeem, type: 'dashed' },
        itemStyle: { color: colors.redeem },
      },
    ],
  }
})
</script>
<template>
  <div class="chart-wrapper">
    <VChart
      :option="option"
      :init-options="{ locale: 'ZH' }"
      autoresize
      aria-label="买入价与赎回价走势"
    />
    <p v-if="rows.length" class="sr-only">
      最近采集时间 {{ formatTime(rows.at(-1)?.collectedAt) }}，买入价
      {{ formatPrice(rows.at(-1)?.buyPriceCents) }} 元每克，赎回价
      {{ formatPrice(rows.at(-1)?.redeemPriceCents) }} 元每克。详细记录见历史记录页面。
    </p>
  </div>
</template>
