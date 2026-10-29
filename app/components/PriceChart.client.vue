<!-- 檔案功能：共用 ECharts 畫布呈現每日首價、當日分時及含 MA 的日周月 K 線。輸入為行情響應與產品控制，輸出觸控／滑鼠提示；縮放按產品、口徑及周期分開保存。相關檔案：useGoldChart、GoldMarketPanel；不補零價、不跨分時空檔。 -->
<script setup lang="ts">
import { computed, ref, toRef } from 'vue'
import { use } from 'echarts/core'
import { LineChart, CandlestickChart } from 'echarts/charts'
import {
  GridComponent,
  TooltipComponent,
  LegendComponent,
  AriaComponent,
  DataZoomComponent,
  MarkLineComponent,
} from 'echarts/components'
import { CanvasRenderer } from 'echarts/renderers'
import 'echarts/i18n/langZH'
import VChart from 'vue-echarts'
import type { EChartsOption, SeriesOption } from 'echarts'
import type {
  MarketChartResponse,
  MarketMode,
  MarketPriceType,
  ProductCode,
} from '../../shared/types'
import { formatPrice, formatTime, productName } from '../../shared/format'
import { MA_PERIODS, marketPriceLabels } from '../../shared/market'
import { useGoldChart } from '../composables/useGoldChart'

use([
  LineChart,
  CandlestickChart,
  GridComponent,
  TooltipComponent,
  LegendComponent,
  AriaComponent,
  DataZoomComponent,
  MarkLineComponent,
  CanvasRenderer,
])
const props = defineProps<{
  data: MarketChartResponse | null
  product: ProductCode
  mode: MarketMode
  priceType: MarketPriceType
}>()
const dark = useState<boolean>('theme-dark', () => false)
const chartInstance = ref<InstanceType<typeof VChart>>()
const { ruyi, bars, averages, rows, points, summary } = useGoldChart(
  toRef(props, 'data'),
  toRef(props, 'product'),
  toRef(props, 'mode'),
  toRef(props, 'priceType'),
)
interface Zoom {
  start: number
  end: number
}
const zooms = useState<Record<string, Zoom>>('gold-market-zooms', () => ({}))
const scope = computed(
  () =>
    `${props.product}:${ruyi.value ? props.data?.range : props.mode}:${ruyi.value ? 'both' : props.priceType}`,
)
const axisTime = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  hour: '2-digit',
  minute: '2-digit',
  hour12: false,
})

/** 保留每種圖表的使用者視窗，輪詢不強制跳回末尾或借用另一個產品的縮放。 */
function captureZoom(event: unknown) {
  const input = event as { start?: number; end?: number; batch?: Zoom[] }
  const value = input.batch?.[0] ?? input
  if (typeof value.start === 'number' && typeof value.end === 'number')
    zooms.value[scope.value] = { start: value.start, end: value.end }
}

const option = computed<EChartsOption>(() => {
  const intraday = !ruyi.value && props.mode === 'intraday'
  const candle = !ruyi.value && !intraday
  const colors = {
    gold: dark.value ? '#D8C295' : '#8C6B2F',
    blue: dark.value ? '#9EBCE2' : '#566E92',
    text: dark.value ? '#A7B0BD' : '#5D6878',
    grid: dark.value ? '#3A4350' : '#DDE2E9',
    up: dark.value ? '#F2A4A4' : '#A43535',
    down: dark.value ? '#8BD1B0' : '#276A50',
    surface: dark.value ? '#20262E' : '#FFFFFF',
  }
  const maColors = dark.value
    ? ['#F2A4A4', '#9EBCE2', '#B9A3F0', '#8BD1B0']
    : ['#B94747', '#4C72AF', '#8060BC', '#388078']
  const categories = ruyi.value
    ? rows.value.map((row) => row.collectedAt.slice(0, 10))
    : bars.value.map((bar) => bar.day)
  const previous = summary.value.previous?.closeCents
  const reference = previous == null ? null : previous / 100
  const zoom = zooms.value[scope.value] ?? {
    start:
      candle && categories.length > 60 ? ((categories.length - 60) / categories.length) * 100 : 0,
    end: 100,
  }
  const series: SeriesOption[] = []
  if (ruyi.value) {
    for (const [key, name, color] of [
      ['buyPriceCents', '买入价', colors.gold],
      ['redeemPriceCents', '赎回价', colors.blue],
    ] as const)
      series.push({
        id: key,
        name,
        type: 'line',
        data: rows.value.map((row) => row[key] / 100),
        symbolSize: 5,
        showSymbol: categories.length < 50,
        smooth: false,
        connectNulls: false,
        lineStyle: { width: 2, color, type: key === 'redeemPriceCents' ? 'dashed' : 'solid' },
        itemStyle: { color },
      })
  } else if (intraday) {
    series.push({
      id: 'intraday',
      name: marketPriceLabels[props.priceType],
      type: 'line',
      data: points.value,
      connectNulls: false,
      smooth: false,
      showSymbol: points.value.length < 3,
      symbolSize: 5,
      lineStyle: { color: colors.gold, width: 2 },
      itemStyle: { color: colors.gold },
      areaStyle: { color: dark.value ? '#D8C2950B' : '#8C6B2F08' },
      markLine:
        reference == null
          ? undefined
          : {
              silent: true,
              symbol: 'none',
              lineStyle: { color: colors.blue, type: 'dashed', width: 1 },
              label: { show: false },
              data: [{ yAxis: reference }],
            },
    })
  } else {
    series.push({
      id: 'ohlc',
      name: marketPriceLabels[props.priceType],
      type: 'candlestick',
      data: bars.value.map((bar) => [
        bar.openCents / 100,
        bar.closeCents / 100,
        bar.lowCents / 100,
        bar.highCents / 100,
      ]),
      barMaxWidth: 18,
      itemStyle: {
        color: colors.surface,
        color0: colors.down,
        borderColor: colors.up,
        borderColor0: colors.down,
        borderWidth: 1.5,
      },
    })
    MA_PERIODS.forEach((period, index) =>
      series.push({
        id: `ma-${period}`,
        name: `MA${period}`,
        type: 'line',
        data: averages.value[period],
        connectNulls: false,
        showSymbol: false,
        smooth: false,
        lineStyle: { width: 1.5, color: maColors[index] },
        itemStyle: { color: maColors[index] },
        z: 5,
      }),
    )
  }
  const extent = points.value.flatMap((point) => (point[1] == null ? [] : [point[1]]))
  if (summary.value.current)
    extent.push(summary.value.current.highCents / 100, summary.value.current.lowCents / 100)
  const distance =
    reference == null || !extent.length
      ? null
      : Math.max(0.02, ...extent.map((value) => Math.abs(value - reference))) * 1.08
  return {
    animation: false,
    textStyle: { fontFamily: 'Noto Sans SC', color: colors.text, fontSize: 12 },
    aria: {
      enabled: true,
      label: {
        description: `${productName(props.product)}${ruyi.value ? '每日首报价，买入价与赎回价折线' : intraday ? marketPriceLabels[props.priceType] + '当日分时，缺失区间断线' : marketPriceLabels[props.priceType] + '开高低收K线与MA5、MA10、MA20、MA60'}。单位元每克，北京时间。可展开查看图表数据。`,
      },
    },
    grid: { top: 20, right: 14, left: 60, bottom: intraday ? 32 : ruyi.value ? 80 : 54 },
    legend: {
      show: ruyi.value,
      bottom: 0,
      icon: 'roundRect',
      itemHeight: 3,
      itemWidth: 16,
      textStyle: { color: colors.text },
    },
    dataZoom: intraday
      ? []
      : [
          {
            id: 'market-inside',
            type: 'inside',
            xAxisIndex: 0,
            zoomOnMouseWheel: false,
            filterMode: 'filter',
            ...zoom,
          },
          {
            id: 'market-slider',
            type: 'slider',
            xAxisIndex: 0,
            filterMode: 'filter',
            bottom: ruyi.value ? 32 : 4,
            height: 20,
            showDetail: false,
            showDataShadow: false,
            backgroundColor: 'transparent',
            borderColor: colors.grid,
            fillerColor: dark.value ? '#D8C29522' : '#8C6B2F16',
            handleStyle: { color: colors.gold },
            ...zoom,
          },
        ],
    tooltip: {
      trigger: 'axis',
      triggerOn: 'mousemove|click|mousewheel',
      confine: true,
      backgroundColor: colors.surface,
      borderColor: colors.grid,
      textStyle: { color: dark.value ? '#F2F4F7' : '#19212D', fontSize: 12 },
      axisPointer: { type: candle ? 'cross' : 'line' },
      formatter: (input: unknown) => {
        const items = (Array.isArray(input) ? input : [input]) as {
          dataIndex?: number
          value?: unknown
        }[]
        const first = items[0]
        if (!first) return ''
        if (intraday) {
          const value = first.value as [number, number | null] | undefined
          if (!value) return ''
          const gap = props.data?.chart.gaps.find(
            (range) => value[0] > Date.parse(range.from) && value[0] < Date.parse(range.to),
          )
          if (gap) return `缺少连续报价<br>${formatTime(gap.from)} 至 ${formatTime(gap.to)}`
          return `${formatTime(new Date(value[0]).toISOString())}<br>${marketPriceLabels[props.priceType]}：${value[1] == null ? '—' : formatPrice(value[1] * 100)}`
        }
        const index = first.dataIndex ?? 0
        if (ruyi.value) {
          const row = rows.value[index]
          return row
            ? `${formatTime(row.collectedAt)}<br>买入价：${formatPrice(row.buyPriceCents)}<br>赎回价：${formatPrice(row.redeemPriceCents)}<br>当日首次成功报价`
            : ''
        }
        const bar = bars.value[index]
        if (!bar) return ''
        const change = bar.closeCents - bar.openCents
        return [
          bar.day === bar.endDay ? bar.day : `${bar.day} 至 ${bar.endDay}`,
          marketPriceLabels[props.priceType],
          `开：${formatPrice(bar.openCents)}  收：${formatPrice(bar.closeCents)}`,
          `高：${formatPrice(bar.highCents)}  低：${formatPrice(bar.lowCents)}`,
          `本周期${change > 0 ? '上涨' : change < 0 ? '下跌' : '持平'}：${change > 0 ? '+' : ''}${formatPrice(change)}`,
          ...MA_PERIODS.map(
            (period) =>
              `MA${period}：${averages.value[period]?.[index] == null ? '—' : formatPrice(averages.value[period]![index]! * 100)}`,
          ),
          `首采 ${formatTime(bar.firstAt)}<br>末采 ${formatTime(bar.lastAt)}`,
          `本地汇总 · ${bar.highLowSource === 'bank' ? '高低价含银行当日范围' : '高低价为已采样范围'}`,
        ].join('<br>')
      },
    },
    xAxis: intraday
      ? {
          type: 'time',
          min: props.data ? Date.parse(`${props.data.day}T09:00:00+08:00`) : undefined,
          max: props.data ? Date.parse(`${props.data.day}T23:00:00+08:00`) : undefined,
          axisLabel: {
            color: colors.text,
            hideOverlap: true,
            formatter: (value: number) => axisTime.format(new Date(value)),
          },
          axisLine: { lineStyle: { color: colors.grid } },
          axisTick: { show: false },
          splitLine: { show: false },
        }
      : {
          type: 'category',
          data: categories,
          boundaryGap: candle,
          axisLabel: {
            color: colors.text,
            hideOverlap: true,
            formatter: (value: string) => value.slice(2).replaceAll('-', '/'),
          },
          axisLine: { lineStyle: { color: colors.grid } },
          axisTick: { show: false },
          splitLine: { show: false },
        },
    yAxis: {
      type: 'value',
      scale: true,
      splitNumber: 4,
      min:
        intraday && distance != null && reference != null
          ? Math.floor((reference - distance) * 100) / 100
          : undefined,
      max:
        intraday && distance != null && reference != null
          ? Math.ceil((reference + distance) * 100) / 100
          : undefined,
      axisLabel: { color: colors.text, formatter: (value: number) => value.toFixed(2) },
      splitLine: { lineStyle: { color: colors.grid, type: 'dashed' } },
    },
    series,
  }
})
</script>
<template>
  <div class="chart-wrapper market-chart-wrapper">
    <VChart
      ref="chartInstance"
      :option="option"
      :update-options="{ replaceMerge: ['series', 'dataZoom', 'xAxis', 'yAxis', 'legend'] }"
      :init-options="{ locale: 'ZH' }"
      autoresize
      :aria-label="`${productName(product)}价格图表`"
      @datazoom="captureZoom"
    />
  </div>
</template>
