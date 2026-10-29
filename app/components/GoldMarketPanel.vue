<!-- 檔案功能：首頁與歷史頁共用行情面板，工具列內嵌周期與價格切換，桌面右側行情、手機移至圖下。輸入為產品和 useGoldHistory 模型；輸出為互動圖表與可展開資料表。相關檔案：useGoldChart、PriceChart、main.css；所有價格口徑各自計算。 -->
<script setup lang="ts">
import { computed, ref, toRef } from 'vue'
import { mdiRefresh, mdiArrowRight } from '@mdi/js'
import type { GoldHistoryModel } from '../composables/useGoldHistory'
import { useGoldChart } from '../composables/useGoldChart'
import { formatPrice, formatTime, productName } from '../../shared/format'
import { MA_PERIODS, marketPriceLabels } from '../../shared/market'
import type { MarketMode, MarketRange, ProductCode } from '../../shared/types'

const props = defineProps<{
  product: ProductCode
  model: GoldHistoryModel
  historyLink?: boolean
}>()
const { chart, range, mode, priceType, chartLoading, chartError, refresh } = props.model
const { ruyi, bars, averages, rows, summary, hasData } = useGoldChart(
  chart,
  toRef(props, 'product'),
  mode,
  priceType,
)
const showData = ref(false)
const ranges: { value: MarketRange; label: string }[] = [
  { value: 'month', label: '1个月' },
  { value: 'threeMonths', label: '3个月' },
  { value: 'year', label: '1年' },
  { value: 'threeYears', label: '3年' },
  { value: 'fiveYears', label: '5年' },
]
const modes: { value: MarketMode; label: string }[] = [
  { value: 'intraday', label: '分时图' },
  { value: 'day', label: '日K线图' },
  { value: 'week', label: '周K线图' },
  { value: 'month', label: '月K线图' },
]
const chartCaption = computed(() =>
  ruyi.value
    ? '每日首报价'
    : mode.value === 'intraday'
      ? `${chart.value?.day ?? props.model.today.value} · 北京时间`
      : '本地日归档 · 元/克',
)
const direction = computed(() =>
  summary.value.change == null
    ? ''
    : summary.value.change > 0
      ? 'market-up'
      : summary.value.change < 0
        ? 'market-down'
        : '',
)
const currentBar = computed(() => summary.value.current)
const provenance = computed(() =>
  currentBar.value
    ? `本地首笔 ${formatTime(currentBar.value.firstAt)}；末笔 ${formatTime(currentBar.value.lastAt)}。${currentBar.value.highLowSource === 'bank' ? '高低价结合工行当日范围。' : '高低价为本地已采样范围。'}`
    : '等待该日期的有效采样。',
)

/** 顯示正負號與文字，不僅使用紅綠顏色表達漲跌。 */
function signed(value: number | null, percent = false): string {
  if (value === null) return '—'
  return `${value > 0 ? '+' : ''}${percent ? value.toFixed(2) + '%' : formatPrice(value)}`
}
/** 展開時才建立資料表，提供鍵盤與觸控均能讀取的圖表資料。 */
function toggleData(event: Event) {
  showData.value = (event.target as HTMLDetailsElement).open
}
</script>
<template>
  <section class="panel market-panel" aria-label="价格走势">
    <div class="market-heading">
      <div>
        <h2>价格走势</h2>
        <p class="small muted">{{ chartCaption }}</p>
      </div>
      <div class="inline-actions">
        <NuxtLink v-if="historyLink" to="/history" class="small market-history-link">
          查看历史
          <AppIcon :path="mdiArrowRight" :size="17" />
        </NuxtLink>
        <v-btn
          variant="text"
          size="small"
          :loading="chartLoading"
          aria-label="更新走势"
          title="更新走势"
          @click="refresh"
        >
          <AppIcon :path="mdiRefresh" :size="20" />
        </v-btn>
      </div>
    </div>
    <div class="market-toolbar">
      <div v-if="ruyi" class="market-tabs" role="group" aria-label="选择走势时间范围">
        <button
          v-for="item in ranges"
          :key="item.value"
          type="button"
          :aria-pressed="range === item.value"
          :class="{ selected: range === item.value }"
          @click="range = item.value"
        >
          {{ item.label }}
        </button>
      </div>
      <div v-else class="market-tabs" role="group" aria-label="选择图表周期">
        <button
          v-for="item in modes"
          :key="item.value"
          type="button"
          :aria-pressed="mode === item.value"
          :class="{ selected: mode === item.value }"
          @click="mode = item.value"
        >
          {{ item.label }}
        </button>
      </div>
      <label v-if="!ruyi" class="market-price-select">
        <span class="sr-only">选择图表价格</span>
        <select v-model="priceType" aria-label="选择图表价格">
          <option v-for="(label, value) in marketPriceLabels" :key="value" :value="value">
            {{ label }}
          </option>
        </select>
      </label>
    </div>
    <div v-if="!ruyi && mode !== 'intraday'" class="market-ma" aria-label="收盘均线">
      <span v-for="(period, index) in MA_PERIODS" :key="period" :class="`ma-${index}`">
        MA{{ period }}
        <strong class="number">
          {{
            formatPrice(averages[period]?.at(-1) == null ? null : averages[period]!.at(-1)! * 100)
          }}
        </strong>
      </span>
    </div>
    <div class="market-grid">
      <div class="market-chart-stage" :aria-busy="chartLoading">
        <LazyPriceChart
          :class="{ 'chart-hidden': !hasData }"
          :data="chart"
          :product="product"
          :mode="mode"
          :price-type="priceType"
        />
        <div v-if="!hasData" class="chart-state" role="status">
          <p v-if="chartLoading">正在读取走势…</p>
          <p v-else-if="chartError" class="event-error">走势暂时无法读取，请点击更新走势重试。</p>
          <EmptyState
            v-else
            :title="ruyi ? '所选范围暂无每日报价' : '暂无可展示的行情'"
            :description="
              ruyi
                ? '等待当天09:00后的首次成功查价，或选择其他时间范围。'
                : mode === 'intraday'
                  ? '当天有效查询将在此显示，也可切换K线查看已有归档。'
                  : '等待有效报价形成日归档。'
            "
          />
        </div>
      </div>
      <aside class="market-summary" :aria-label="`${productName(product)}行情摘要`">
        <div class="market-summary-heading">
          <h3>最新报价</h3>
          <span class="small muted">元/克</span>
        </div>
        <dl v-if="ruyi" class="market-facts">
          <div>
            <dt>买入价</dt>
            <dd class="number">{{ formatPrice(chart?.latest?.buyPriceCents) }}</dd>
          </div>
          <div>
            <dt>赎回价</dt>
            <dd class="number">{{ formatPrice(chart?.latest?.redeemPriceCents) }}</dd>
          </div>
          <div>
            <dt>价差</dt>
            <dd class="number">
              {{
                formatPrice(
                  chart?.latest ? chart.latest.buyPriceCents - chart.latest.redeemPriceCents : null,
                )
              }}
            </dd>
          </div>
        </dl>
        <template v-else>
          <dl class="market-facts market-live-facts">
            <div>
              <dt>主动积存价</dt>
              <dd class="number">{{ formatPrice(chart?.latest?.buyPriceCents) }}</dd>
            </div>
            <div>
              <dt>定投价</dt>
              <dd class="number">{{ formatPrice(chart?.latest?.regularPriceCents) }}</dd>
            </div>
            <div>
              <dt>赎回价</dt>
              <dd class="number">{{ formatPrice(chart?.latest?.redeemPriceCents) }}</dd>
            </div>
          </dl>
          <div
            class="market-change"
            :class="direction"
            :aria-label="`较前收${summary.change == null ? '暂无比较基准' : summary.change >= 0 ? '上涨' : '下跌'}`"
          >
            <strong class="number">{{ signed(summary.change) }}</strong>
            <span class="number">{{ signed(summary.changePercent, true) }}</span>
          </div>
          <p class="market-basis small muted">
            {{ marketPriceLabels[priceType] }} ·
            {{
              summary.change == null
                ? '暂无比较基准'
                : summary.change === 0
                  ? '与前收持平'
                  : summary.change > 0
                    ? '较前收上涨'
                    : '较前收下跌'
            }}
          </p>
          <dl class="market-facts market-reference-facts" :title="provenance">
            <div>
              <dt><abbr :title="provenance">开盘参考价</abbr></dt>
              <dd class="number">{{ formatPrice(currentBar?.openCents) }}</dd>
            </div>
            <div>
              <dt>最高价</dt>
              <dd class="number market-up">{{ formatPrice(currentBar?.highCents) }}</dd>
            </div>
            <div>
              <dt>最低价</dt>
              <dd class="number market-down">{{ formatPrice(currentBar?.lowCents) }}</dd>
            </div>
            <div>
              <dt>
                <abbr
                  :title="
                    summary.previous
                      ? `${summary.previous.day} 本地末笔报价，非银行官方收盘价。`
                      : '没有更早的日归档。'
                  "
                >
                  前收参考价
                </abbr>
              </dt>
              <dd class="number">{{ formatPrice(summary.previous?.closeCents) }}</dd>
            </div>
          </dl>
          <p v-if="summary.previous" class="small muted market-reference-date">
            前收基准 {{ summary.previous.day }}
          </p>
        </template>
        <p class="small muted market-updated">
          {{ chart?.observedUntil ? formatTime(chart.observedUntil) : '等待查价' }}
        </p>
      </aside>
    </div>
    <p v-if="chartError && hasData" class="event-error small" role="alert">
      走势暂时无法更新，当前保留已读取的行情。
    </p>
    <details v-if="hasData" class="market-data" @toggle="toggleData">
      <summary class="small muted">查看图表数据</summary>
      <div v-if="showData" class="table-wrap" tabindex="0" aria-label="图表数据，可横向滚动">
        <table class="history-table">
          <caption class="sr-only">{{ productName(product) }}图表数据，单位元每克</caption>
          <thead>
            <tr>
              <th>日期 / 时间</th>
              <template v-if="ruyi">
                <th class="numeric">买入价</th>
                <th class="numeric">赎回价</th>
              </template>
              <template v-else-if="mode !== 'intraday'">
                <th class="numeric">开</th>
                <th class="numeric">高</th>
                <th class="numeric">低</th>
                <th class="numeric">收</th>
              </template>
              <th v-else class="numeric">{{ marketPriceLabels[priceType] }}</th>
            </tr>
          </thead>
          <tbody v-if="!ruyi && mode !== 'intraday'">
            <tr v-for="bar in bars" :key="bar.day">
              <td>{{ bar.day }}</td>
              <td
                v-for="key in ['openCents', 'highCents', 'lowCents', 'closeCents'] as const"
                :key="key"
                class="numeric number"
              >
                {{ formatPrice(bar[key]) }}
              </td>
            </tr>
          </tbody>
          <tbody v-else>
            <tr v-for="row in rows" :key="`${row.id}-${row.collectedAt}`">
              <td>{{ formatTime(row.collectedAt) }}</td>
              <template v-if="ruyi">
                <td class="numeric number">{{ formatPrice(row.buyPriceCents) }}</td>
                <td class="numeric number">{{ formatPrice(row.redeemPriceCents) }}</td>
              </template>
              <td v-else class="numeric number">
                {{
                  formatPrice(
                    priceType === 'buy'
                      ? row.buyPriceCents
                      : priceType === 'redeem'
                        ? row.redeemPriceCents
                        : row.regularPriceCents,
                  )
                }}
              </td>
            </tr>
          </tbody>
        </table>
      </div>
    </details>
  </section>
</template>
