<!-- 文件功能：按北京时间日期筛选历史，展示双价格走势、分页记录和变价记录，导出当前筛选范围的中文表格。 -->
<script setup lang="ts">
import { mdiDownload, mdiFilterOutline } from '@mdi/js'
import { formatPrice, formatTime, productName } from '../../shared/format'
import {
  ACCUMULATION_PRODUCT_CODE,
  PRODUCT_CODE,
  PRODUCTS,
  type HistoryPreset,
  type HistoryResponse,
  type ProductCode,
} from '../../shared/types'
import { historyRange, validCalendarDay } from '../../shared/dates'
useHead({ title: '历史记录 · 黄金眼' })
const initialRange = useState('history-initial-range', () => historyRange('week'))
const range = ref<HistoryPreset | 'custom'>('week')
const from = ref(initialRange.value.from ?? '')
const to = ref(initialRange.value.to)
const onlyChanged = ref(false)
const applied = ref<{ from?: string; to: string; onlyChanged: string }>({
  from: from.value,
  to: to.value,
  onlyChanged: 'false',
})
const { product } = useProductSelection()
const pages = reactive<Record<ProductCode, number>>({ '080020000501': 1, '080020000521': 1 })
const page = computed({
  get: () => pages[product.value],
  set: (value: number) => {
    pages[product.value] = value
  },
})
const histories = await Promise.all(
  PRODUCTS.map(({ code }) =>
    useFetch<HistoryResponse>('/api/quotes/history', {
      key: `history-list-${code}`,
      query: computed(() => ({ product: code, ...applied.value, page: pages[code], pageSize: 30 })),
    }),
  ),
)
const history = computed(
  () => histories[PRODUCTS.findIndex((item) => item.code === product.value)]!,
)
// 同一日期范围分别缓存两种走势；切换只更换曲线数据，保留画布和固定图表空间。
const charts = await Promise.all(
  PRODUCTS.map(({ code }) =>
    useFetch<HistoryResponse>('/api/quotes/history', {
      key: `history-chart-${code}`,
      query: computed(() => ({ product: code, ...applied.value, view: 'chart' })),
      lazy: true,
    }),
  ),
)
const chart = computed(() => charts[PRODUCTS.findIndex((item) => item.code === product.value)]!)
const selectedChart = computed(() => chart.value.data.value)
const chartLoading = computed(() => chart.value.status.value === 'pending')
const chartError = computed(() => !!chart.value.error.value)
const { notify } = useFeedback()
const filterError = ref('')
const exporting = ref(false)
const selectedHistory = computed(() => history.value.data.value)
const pageCount = computed(() => Math.max(1, Math.ceil((selectedHistory.value?.total ?? 0) / 30)))
const visibleRows = computed(() => selectedHistory.value?.rows)
useVisiblePolling(async () => {
  await Promise.all([...histories, ...charts].map((item) => item.refresh()))
})
/** 只在点击筛选后应用日期，避免填写一半时反复查询；失败保留填写内容。 */
function applyFilters() {
  filterError.value = ''
  if ((!from.value && range.value !== 'all') || !to.value) {
    filterError.value = '请选择开始日期和结束日期。'
    return
  }
  if ((from.value && !validCalendarDay(from.value)) || !validCalendarDay(to.value)) {
    filterError.value = '请选择有效的日历日期。'
    return
  }
  if (from.value > to.value) {
    filterError.value = '开始日期不能晚于结束日期。'
    return
  }
  for (const item of PRODUCTS) pages[item.code] = 1
  applied.value = {
    from: from.value || undefined,
    to: to.value,
    onlyChanged: String(onlyChanged.value),
  }
}
/** 快捷范围同时更新日期、图表、分页记录与导出；自定义等待用户点击筛选。 */
function selectRange(value: HistoryPreset | 'custom') {
  if (value === 'custom') return
  const dates = historyRange(value)
  from.value = dates.from ?? ''
  to.value = dates.to
  applyFilters()
}
async function exportHistory() {
  const filters = { product: product.value, ...applied.value }
  exporting.value = true
  try {
    const body = await $fetch<string>('/api/quotes/history', {
      query: { ...filters, format: 'csv' },
      responseType: 'text',
    })
    const url = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `黄金眼_${productName(filters.product)}历史记录_${filters.from ?? '全部'}_${filters.to}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    notify(`${productName(filters.product)}历史记录已导出。`)
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    exporting.value = false
  }
}
</script>
<template>
  <div class="page-stack">
    <PageHeading title="历史记录" description="按产品和时间范围，回看价格的变化。">
      <v-btn variant="outlined" :loading="exporting" @click="exportHistory">
        <AppIcon :path="mdiDownload" class="mr-2" />
        导出历史
      </v-btn>
    </PageHeading>
    <ProductSelector v-model="product" />
    <section class="panel">
      <form @submit.prevent="applyFilters">
        <TimeRangePicker v-model="range" custom @update:model-value="selectRange" />
        <div class="filter-row">
          <DateField
            v-model="from"
            label="开始日期"
            :max="to || undefined"
            @update:model-value="range = 'custom'"
          />
          <DateField
            v-model="to"
            label="结束日期"
            :min="from || undefined"
            @update:model-value="range = 'custom'"
          />
          <v-btn
            type="submit"
            color="primary"
            :loading="history.status.value === 'pending'"
            style="margin-top: 4px"
          >
            <AppIcon :path="mdiFilterOutline" class="mr-2" />
            筛选记录
          </v-btn>
        </div>
        <v-checkbox
          v-model="onlyChanged"
          label="仅看变价（买入价或赎回价有变化）"
          color="primary"
          hide-details
        />
        <p class="small muted">日期范围包含开始和结束当天，按北京时间筛选。</p>
        <v-alert v-if="filterError" type="error" variant="tonal" class="mt-4" role="alert">
          {{ filterError }}
        </v-alert>
      </form>
    </section>
    <section class="panel">
      <div class="section-heading">
        <div>
          <h2>价格走势</h2>
          <p>{{ applied.from ? `${applied.from} 至 ${applied.to}` : '全部历史记录' }}</p>
        </div>
        <span class="small muted">
          {{ applied.onlyChanged === 'true' ? '变价记录' : '采集记录' }}
        </span>
      </div>
      <div class="chart-stage" :aria-busy="chartLoading">
        <LazyPriceChart
          :class="{ 'chart-hidden': !selectedChart?.rows.length }"
          :rows="selectedChart?.rows ?? []"
          :product="product"
          :from="selectedChart?.from"
          :to="selectedChart?.to"
          :observed-until="selectedChart?.observedUntil"
        />
        <div v-if="!selectedChart?.rows.length" class="chart-state" role="status">
          <p v-if="chartLoading">正在读取走势…</p>
          <p v-else-if="chartError" class="event-error">走势暂时无法读取，请检查筛选日期后重试。</p>
          <EmptyState
            v-else
            title="所选日期没有记录"
            description="调整日期范围，或先在金价监控页进行查价。"
          />
        </div>
      </div>
      <p v-if="chartError && selectedChart?.rows.length" class="event-error mt-4" role="alert">
        走势暂时无法更新，当前保留已读取的记录。
      </p>
      <p v-if="(selectedChart?.total ?? 0) > 1200" class="small muted mt-4">
        图表保留时间段首末值及价格高低点，完整记录可以导出查看。
      </p>
      <p v-if="product === PRODUCT_CODE && selectedChart?.rows.length" class="small muted mt-4">
        如意金积存沿用最近变价记录，阶梯线延续到最近成功查价；延续线不会新增历史记录。
      </p>
    </section>
    <section class="panel">
      <div class="section-heading">
        <h2>采集记录</h2>
        <span class="small muted">
          共 {{ new Intl.NumberFormat('zh-CN').format(selectedHistory?.total ?? 0) }} 条
        </span>
      </div>
      <v-alert v-if="history.error.value" type="error" variant="tonal">
        记录暂时无法读取，请检查日期或网络后重试。
        <v-btn variant="text" @click="history.refresh()">重新读取</v-btn>
      </v-alert>
      <p
        v-else-if="history.status.value === 'pending' && !selectedHistory"
        class="muted"
        role="status"
      >
        正在读取历史…
      </p>
      <template v-else-if="visibleRows?.length">
        <div class="table-wrap" tabindex="0" aria-label="采集记录，可横向滚动">
          <table class="history-table">
            <caption class="sr-only">
              工行{{ productName(product) }}历史采集记录，价格单位元每克
            </caption>
            <thead>
              <tr>
                <th scope="col">采集时间</th>
                <th scope="col" class="numeric">买入价</th>
                <th scope="col" class="numeric">赎回价</th>
                <th v-if="product === PRODUCT_CODE" scope="col" class="numeric">价差</th>
                <th v-if="product === ACCUMULATION_PRODUCT_CODE" scope="col" class="numeric">
                  定期积存价
                </th>
                <th scope="col">采集方式</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in visibleRows" :key="row.id">
                <td>{{ formatTime(row.collectedAt) }}</td>
                <td class="numeric number">{{ formatPrice(row.buyPriceCents) }}</td>
                <td class="numeric number">{{ formatPrice(row.redeemPriceCents) }}</td>
                <td v-if="product === PRODUCT_CODE" class="numeric number">
                  {{ formatPrice(row.buyPriceCents - row.redeemPriceCents) }}
                </td>
                <td v-if="product === ACCUMULATION_PRODUCT_CODE" class="numeric number">
                  {{ formatPrice(row.regularPriceCents) }}
                </td>
                <td class="muted">{{ row.source === 'manual' ? '手动查价' : '自动查价' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div class="pagination">
          <v-btn variant="text" :disabled="page <= 1" @click="page--">上一页</v-btn>
          <span>第 {{ page }} / {{ pageCount }} 页</span>
          <v-btn variant="text" :disabled="page >= pageCount" @click="page++">下一页</v-btn>
        </div>
      </template>
      <EmptyState
        v-else
        title="没有符合条件的记录"
        description="试着选择更大的日期范围，或取消仅看变价。"
      />
    </section>
  </div>
</template>
