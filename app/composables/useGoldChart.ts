/** 檔案功能：將行情響應轉為日周月 K 線、均線、分時點與摘要；輸入為響應及控制 Ref，輸出唯讀 computed。相關檔案：shared/market.ts、GoldMarketPanel、PriceChart；不修改快取原資料。 */
import { computed, type Ref } from 'vue'
import {
  aggregateBars,
  intradayPoints,
  marketPrice,
  marketSummary,
  movingAverages,
  quoteMarketDay,
} from '../../shared/market'
import {
  PRODUCT_CODE,
  type MarketChartResponse,
  type MarketMode,
  type MarketPriceType,
  type ProductCode,
} from '../../shared/types'

/** 周月使用完整日歸檔聚合，均線先計算再縮放，避免視窗左端丟失預熱資料。 */
export function useGoldChart(
  data: Ref<MarketChartResponse | null>,
  product: Ref<ProductCode>,
  mode: Ref<MarketMode>,
  priceType: Ref<MarketPriceType>,
) {
  const ruyi = computed(() => product.value === PRODUCT_CODE)
  const bars = computed(() =>
    aggregateBars(
      data.value?.bars ?? [],
      mode.value === 'intraday' ? 'day' : mode.value,
      priceType.value,
    ),
  )
  const averages = computed(() => movingAverages(bars.value))
  const rows = computed(() =>
    (data.value?.rows ?? []).filter(
      (row) => ruyi.value || quoteMarketDay(row, priceType.value) === data.value?.day,
    ),
  )
  const points = computed(() =>
    intradayPoints(
      data.value?.rows ?? [],
      priceType.value,
      data.value?.chart.gaps ?? [],
      data.value?.day,
    ),
  )
  const summary = computed(() => marketSummary(data.value, priceType.value))
  const hasData = computed(() =>
    ruyi.value
      ? rows.value.length > 0
      : mode.value === 'intraday'
        ? rows.value.some((row) => marketPrice(row, priceType.value) != null)
        : bars.value.length > 0,
  )
  return { ruyi, bars, averages, rows, points, summary, hasData }
}
