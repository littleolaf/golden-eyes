<!-- 文件功能：客户端双价格走势、空档与缩放；只连接连续采集区间，如意金同价线需观察信息支持，保留同一个画布。 -->
<script setup lang="ts">
import { use } from 'echarts/core'
import { LineChart } from 'echarts/charts'
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  AriaComponent,
  DataZoomComponent,
  MarkAreaComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import 'echarts/i18n/langZH'
import VChart from 'vue-echarts'
import type { EChartsOption } from 'echarts'
import type { GoldQuote, ProductCode, HistoryChartData } from '../../shared/types'
import { formatTime, formatPrice, productName } from '../../shared/format'
import { PRODUCT_CODE } from '../../shared/types'
import { priceTimeline } from '../../shared/chart'
use([
  LineChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  AriaComponent,
  DataZoomComponent,
  MarkAreaComponent,
  CanvasRenderer,
])
const props = defineProps<{
  rows: GoldQuote[]
  product?: ProductCode
  from?: string
  to?: string
  chart?: HistoryChartData
}>()
const dark = useState<boolean>('theme-dark', () => false)
const chartInstance = ref<InstanceType<typeof VChart>>()
const timeline = computed(() => priceTimeline(props.rows, props.chart, props.from, props.to))
// 时间范围改变时恢复完整范围；轮询和产品切换保留用户缩放与同一个画布。
watch(
  () => [props.from, props.to],
  () => {
    chartInstance.value?.dispatchAction({ type: 'dataZoom', start: 0, end: 100 })
  },
)
const option = computed<EChartsOption>(() => {
  const ruyi = (props.product ?? props.rows[0]?.product ?? PRODUCT_CODE) === PRODUCT_CODE
  const from = props.from ? Date.parse(props.from) : undefined
  const to = props.to ? Date.parse(props.to) : undefined
  const chartData = (type: 'buyPriceCents' | 'redeemPriceCents') => {
    return timeline.value.points.map((point) => ({
      value: [point.timestamp, point[type] === null ? null : point[type] / 100],
      symbolSize: point.symbolSize,
    }))
  }
  const firstTime = timeline.value.points[0]?.timestamp ?? 0
  const lastTime = timeline.value.points.at(-1)?.timestamp ?? 0
  // 使用实际报价及已确认观察的可见范围，不根据最后成功时间跨越未知区间补线。
  const visibleFrom = Math.max(from ?? firstTime, firstTime)
  const visibleTo = Math.min(to ?? Infinity, lastTime)
  const span = visibleTo - visibleFrom
  const hasExtent = timeline.value.points.length > 0 && span > 0
  const axisDate = new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    ...(span > 180 * 86400000
      ? { year: 'numeric', month: '2-digit' }
      : { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hour12: false }),
  })
  const colors = {
    buy: dark.value ? '#D8C295' : '#8C6B2F',
    redeem: dark.value ? '#9EBCE2' : '#566E92',
    text: dark.value ? '#A7B0BD' : '#5D6878',
    line: dark.value ? '#3A4350' : '#DDE2E9',
  }
  return {
    // 切换产品和轮询更新时直接替换曲线，保留同一个画布与坐标区。
    animation: false,
    textStyle: { fontFamily: 'Noto Sans SC', color: colors.text },
    aria: {
      enabled: true,
      label: {
        description: `${productName(props.product ?? props.rows[0]?.product ?? PRODUCT_CODE)}买入价与赎回价走势。单位元每克，时间为北京时间。支持拖动底部时间条缩放，详细数据见历史记录。`,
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
    grid: { top: 24, right: 16, bottom: 92, left: 60 },
    dataZoom: [
      {
        id: 'time-scroll',
        type: 'inside',
        xAxisIndex: 0,
        filterMode: 'none',
        zoomOnMouseWheel: false,
      },
      {
        id: 'time-slider',
        type: 'slider',
        xAxisIndex: 0,
        filterMode: 'none',
        bottom: 36,
        height: 22,
        showDetail: false,
        showDataShadow: false,
        borderColor: colors.line,
        backgroundColor: 'transparent',
        fillerColor: dark.value ? '#D8C29528' : '#8C6B2F18',
        handleStyle: { color: colors.buy, borderColor: colors.buy },
        textStyle: { color: colors.text },
      },
    ],
    tooltip: {
      trigger: 'axis',
      confine: true,
      formatter: (params) => {
        const items = Array.isArray(params) ? params : [params]
        const first = items[0]
        const timestamp = Array.isArray(first?.value) ? Number(first.value[0]) : NaN
        if (!Number.isFinite(timestamp)) return ''
        const gap = timeline.value.gaps.find(
          (range) => timestamp > Date.parse(range.from) && timestamp < Date.parse(range.to),
        )
        if (gap) return `缺少连续采集数据<br>${formatTime(gap.from)} 至 ${formatTime(gap.to)}`
        const point = timeline.value.points.find((item) => item.timestamp === timestamp)
        const priced = items.filter(
          (item) =>
            Array.isArray(item.value) &&
            item.value[1] !== null &&
            item.value[1] !== undefined &&
            Number.isFinite(Number(item.value[1])),
        )
        if (!priced.length) return ''
        return [
          point?.recordedAt && Date.parse(point.recordedAt) !== timestamp
            ? `${formatTime(new Date(timestamp).toISOString())}<br>已查价，沿用 ${formatTime(point.recordedAt)} 的记录价格`
            : formatTime(new Date(timestamp).toISOString()),
          ...priced.map((item) => {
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
      min: hasExtent ? visibleFrom : undefined,
      max: hasExtent ? visibleTo : undefined,
      axisLine: { lineStyle: { color: colors.line } },
      axisTick: { show: false },
      axisLabel: {
        color: colors.text,
        hideOverlap: true,
        formatter: (value: number) => axisDate.format(new Date(value)),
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
        id: 'buy',
        name: '买入价',
        type: 'line',
        data: chartData('buyPriceCents'),
        connectNulls: false,
        step: ruyi ? 'end' : false,
        showSymbol: true,
        symbolSize: 6,
        smooth: false,
        lineStyle: { width: 2, color: colors.buy },
        itemStyle: { color: colors.buy },
        markArea: {
          silent: false,
          label: { show: false },
          itemStyle: { color: dark.value ? '#A7B0BD12' : '#5D687810' },
          tooltip: { trigger: 'item', formatter: '{b}' },
          data: timeline.value.gaps.map((gap) => [
            {
              name: `缺少连续采集数据：${formatTime(gap.from)} 至 ${formatTime(gap.to)}`,
              xAxis: Date.parse(gap.from),
            },
            { xAxis: Date.parse(gap.to) },
          ]),
        },
      },
      {
        id: 'redeem',
        name: '赎回价',
        type: 'line',
        data: chartData('redeemPriceCents'),
        connectNulls: false,
        step: ruyi ? 'end' : false,
        showSymbol: true,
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
      ref="chartInstance"
      :option="option"
      :init-options="{ locale: 'ZH' }"
      autoresize
      aria-label="买入价与赎回价走势"
    />
    <p v-if="rows.length" class="sr-only">
      最近报价记录时间 {{ formatTime(rows.at(-1)?.collectedAt) }}，买入价
      {{ formatPrice(rows.at(-1)?.buyPriceCents) }} 元每克，赎回价
      {{ formatPrice(rows.at(-1)?.redeemPriceCents) }} 元每克。详细记录见历史记录页面。
    </p>
  </div>
</template>
