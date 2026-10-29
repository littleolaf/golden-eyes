/**
 * 檔案功能：首頁與歷史頁共用行情請求、產品控制、明細分頁與跨日輪詢。
 * 輸入：產品 Ref 及是否需要明細；輸出：獨立快取的圖表、明細、狀態與刷新方法。
 * 相關檔案：GoldMarketPanel.vue、history.vue、index.vue、quotes/chart.get.ts。
 * 注意：輪詢只讀本地 API，不觸發銀行採集；各產品、分時與日歸檔使用不同快取鍵。
 */
import { computed, watch, type Ref } from 'vue'
import { useFetch, useState } from '#app'
import { calendarDay } from '../../shared/dates'
import {
  PRODUCT_CODE,
  ACCUMULATION_PRODUCT_CODE,
  PRODUCTS,
  type HistoryResponse,
  type MarketChartResponse,
  type MarketMode,
  type MarketPriceType,
  type MarketRange,
  type ProductCode,
} from '../../shared/types'
import { useVisiblePolling } from './useVisiblePolling'

interface Controls {
  range: MarketRange
  mode: MarketMode
  priceType: MarketPriceType
  page: number
}

/** 在 setup 階段註冊全部請求及生命週期；ready 可由頁面等待 SSR 首次資料。 */
export function useGoldHistory(product: Ref<ProductCode>, records = false) {
  const controls = useState<Record<ProductCode, Controls>>('gold-market-controls', () => ({
    [PRODUCT_CODE]: { range: 'month', mode: 'intraday', priceType: 'buy', page: 1 },
    [ACCUMULATION_PRODUCT_CODE]: { range: 'month', mode: 'intraday', priceType: 'buy', page: 1 },
  }))
  const today = useState('gold-market-day', () => calendarDay())
  const savedCharts = useState<Record<string, MarketChartResponse>>(
    'gold-market-chart-snapshots',
    () => ({}),
  )
  const savedLists = useState<Record<string, HistoryResponse>>(
    'gold-market-list-snapshots',
    () => ({}),
  )
  const datasets = [
    { product: PRODUCT_CODE, mode: 'daily' },
    { product: ACCUMULATION_PRODUCT_CODE, mode: 'intraday' },
    { product: ACCUMULATION_PRODUCT_CODE, mode: 'daily' },
  ] as const
  const requests = datasets.map((dataset) =>
    useFetch<MarketChartResponse>('/api/quotes/chart', {
      key: `gold-chart-${dataset.product}-${dataset.mode}`,
      query: computed(() => ({
        ...dataset,
        range: dataset.product === PRODUCT_CODE ? controls.value[PRODUCT_CODE].range : 'month',
      })),
      watch: dataset.mode === 'intraday' ? [today] : undefined,
      lazy: true,
    }),
  )
  for (const request of requests)
    watch(
      request.data,
      (data) => {
        if (data) savedCharts.value[`${data.product}:${data.mode}:${data.range}`] = data
      },
      { immediate: true },
    )
  const lists = records
    ? PRODUCTS.map(({ code }) =>
        useFetch<HistoryResponse>('/api/quotes/history', {
          key: `gold-records-${code}`,
          query: computed(() => ({ product: code, page: controls.value[code].page, pageSize: 30 })),
          watch: [today],
          lazy: true,
        }),
      )
    : []
  for (const request of lists)
    watch(
      request.data,
      (data) => {
        if (data)
          savedLists.value[
            `${data.product}:${data.page}:${data.product === PRODUCT_CODE ? '' : data.day}`
          ] = data
      },
      { immediate: true },
    )
  const range = computed({
    get: () => controls.value[product.value].range,
    set: (value: MarketRange) => {
      controls.value[product.value].range = value
    },
  })
  const mode = computed({
    get: () => controls.value[product.value].mode,
    set: (value: MarketMode) => {
      controls.value[product.value].mode = value
    },
  })
  const priceType = computed({
    get: () => controls.value[product.value].priceType,
    set: (value: MarketPriceType) => {
      controls.value[product.value].priceType = value
    },
  })
  const page = computed({
    get: () => controls.value[product.value].page,
    set: (value: number) => {
      controls.value[product.value].page = value
    },
  })
  const selected = computed(
    () => requests[product.value === PRODUCT_CODE ? 0 : mode.value === 'intraday' ? 1 : 2]!,
  )
  const chart = computed(() => {
    const queryMode =
      product.value === PRODUCT_CODE || mode.value !== 'intraday' ? 'daily' : 'intraday'
    const queryRange = product.value === PRODUCT_CODE ? range.value : 'month'
    const fresh = selected.value.data.value
    const data =
      fresh?.range === queryRange
        ? fresh
        : savedCharts.value[`${product.value}:${queryMode}:${queryRange}`]
    if (!data || data.product !== product.value) return null
    if (product.value === PRODUCT_CODE && data.range !== range.value) return null
    if (data.mode === 'intraday' && data.day !== today.value) return null
    return data
  })
  const list = computed(() => lists[product.value === PRODUCT_CODE ? 0 : 1])
  const history = computed(() => {
    const fresh = list.value?.data.value
    const data =
      fresh?.page === page.value
        ? fresh
        : savedLists.value[
            `${product.value}:${page.value}:${product.value === PRODUCT_CODE ? '' : today.value}`
          ]
    return product.value !== PRODUCT_CODE && data?.day !== today.value ? undefined : data
  })
  const pageCount = computed(() => Math.max(1, Math.ceil((history.value?.total ?? 0) / 30)))
  const chartLoading = computed(() => selected.value.status.value === 'pending')
  const chartError = computed(() => !!selected.value.error.value)
  const listLoading = computed(() => list.value?.status.value === 'pending')
  const listError = computed(() => !!list.value?.error.value)
  watch(today, () => {
    for (const item of Object.values(controls.value)) item.page = 1
  })
  // 自動收縮或手動清理可能縮短最後一頁，主動退回有效頁碼。
  watch([pageCount, history], () => {
    if (page.value > pageCount.value) page.value = pageCount.value
  })

  /** 跨日更新查詢日並重設頁碼；失敗保留同產品最後成功資料。 */
  async function refresh() {
    today.value = calendarDay()
    await Promise.all(
      [...requests, ...lists].map((request) => request.refresh({ dedupe: 'defer' })),
    )
  }
  /** 匯出範圍由產品保留策略決定，與圖表周期無關。 */
  async function exportCsv() {
    return await $fetch<string>('/api/quotes/history', {
      query: { product: product.value, format: 'csv' },
      responseType: 'text',
    })
  }
  useVisiblePolling(refresh)
  return {
    range,
    mode,
    priceType,
    page,
    pageCount,
    today,
    chart,
    history,
    chartLoading,
    chartError,
    listLoading,
    listError,
    refresh,
    exportCsv,
    ready: Promise.all([...requests, ...lists]),
  }
}
export type GoldHistoryModel = ReturnType<typeof useGoldHistory>
