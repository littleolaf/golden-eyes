<!-- 文件功能：按北京时间日期筛选历史，展示双价格走势、分页记录和变价记录，导出当前筛选范围的中文表格。 -->
<script setup lang="ts">
import { mdiDownload, mdiFilterOutline } from '@mdi/js'
import type { HistoryResponse } from '../../shared/types'
import { formatPrice, formatTime, productName } from '../../shared/format'
import { ACCUMULATION_PRODUCT_CODE } from '../../shared/types'
useHead({ title: '历史记录 · 黄金眼' })
function localDay(offset = 0): string {
  return new Date(Date.now() + 8 * 3600000 + offset * 86400000).toISOString().slice(0, 10)
}
const from = ref(localDay(-6))
const to = ref(localDay())
const onlyChanged = ref(false)
const applied = ref({ from: from.value, to: to.value, onlyChanged: 'false' })
const page = ref(1)
const { product } = useProductSelection()
watch(product, () => {
  page.value = 1
})
const query = computed(() => ({
  product: product.value,
  ...applied.value,
  page: page.value,
  pageSize: 30,
}))
const history = await useFetch<HistoryResponse>('/api/quotes/history', { query })
const chartQuery = computed(() => ({ product: product.value, ...applied.value, view: 'chart' }))
const chart = await useFetch<HistoryResponse>('/api/quotes/history', {
  query: chartQuery,
  lazy: true,
})
const selectedChart = computed(() =>
  chart.data.value?.product === product.value ? chart.data.value : null,
)
const { notify } = useFeedback()
const filterError = ref('')
const exporting = ref(false)
const selectedHistory = computed(() =>
  history.data.value?.product === product.value ? history.data.value : null,
)
const pageCount = computed(() => Math.max(1, Math.ceil((selectedHistory.value?.total ?? 0) / 30)))
const visibleRows = computed(() => selectedHistory.value?.rows)
useVisiblePolling(async () => {
  await Promise.all([history.refresh(), chart.refresh()])
})
/** 只在点击筛选后应用日期，避免填写一半时反复查询；失败保留填写内容。 */
function applyFilters() {
  filterError.value = ''
  if (!from.value || !to.value) {
    filterError.value = '请选择开始日期和结束日期。'
    return
  }
  if (from.value > to.value) {
    filterError.value = '开始日期不能晚于结束日期。'
    return
  }
  page.value = 1
  applied.value = { from: from.value, to: to.value, onlyChanged: String(onlyChanged.value) }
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
    link.download = `黄金眼_${productName(filters.product)}历史记录_${filters.from}_${filters.to}.csv`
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
    <PageHeading title="历史记录" description="回看每一次采集，观察价格的变化。">
      <v-btn variant="outlined" :loading="exporting" @click="exportHistory">
        <AppIcon :path="mdiDownload" class="mr-2" />
        导出历史
      </v-btn>
    </PageHeading>
    <ProductSelector v-model="product" />
    <section class="panel">
      <form @submit.prevent="applyFilters">
        <div class="filter-row">
          <DateField v-model="from" label="开始日期" :max="to || undefined" />
          <DateField v-model="to" label="结束日期" :min="from || undefined" />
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
          <p>{{ applied.from }} 至 {{ applied.to }}</p>
        </div>
        <span class="small muted">
          {{ applied.onlyChanged === 'true' ? '变价记录' : '采集记录' }}
        </span>
      </div>
      <div
        v-if="chart.status.value === 'pending' && !selectedChart"
        class="chart-placeholder"
        role="status"
      >
        正在读取走势…
      </div>
      <v-alert v-else-if="chart.error.value" type="error" variant="tonal">
        走势暂时无法读取，请检查筛选日期后重试。
      </v-alert>
      <LazyPriceChart
        v-else-if="selectedChart?.rows.length"
        :key="product"
        :rows="selectedChart.rows"
      />
      <EmptyState
        v-else
        title="所选日期没有记录"
        description="调整日期范围，或先在金价监控页进行查价。"
      />
      <p v-if="(selectedChart?.total ?? 0) > 1200" class="small muted mt-4">
        图表保留时间段首末值及价格高低点，完整记录可以导出查看。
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
                <th scope="col" class="numeric">价差</th>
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
                <td class="numeric number">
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
