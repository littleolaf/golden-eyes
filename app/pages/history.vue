<!-- 檔案功能：共用行情圖表、如意金最近十次變價與積存金當日查詢明細。輸入為 useGoldHistory；輸出為分頁表格與保留範圍 CSV，圖表周期不改變明細範圍。相關檔案：GoldMarketPanel、quotes/history.get.ts；所有時間為北京時間。 -->
<script setup lang="ts">
import { mdiDownload } from '@mdi/js'
import { formatPrice, formatTime, productName } from '../../shared/format'
import { PRODUCT_CODE } from '../../shared/types'
import { useGoldHistory } from '../composables/useGoldHistory'
import GoldMarketPanel from '../components/GoldMarketPanel.vue'
useHead({ title: '历史记录 · 黄金眼' })
const { product } = useProductSelection()
const model = useGoldHistory(product, true)
const { history, page, pageCount, today, listLoading, listError } = model
const { notify } = useFeedback()
const exporting = ref(false)
const recordTitle = computed(() => (product.value === PRODUCT_CODE ? '历史报价' : '当日查询记录'))

/** 匯出保留明細，產品和檔名以發起匯出當下選擇為準。 */
async function exportHistory() {
  const requestedProduct = product.value
  const title = recordTitle.value
  exporting.value = true
  try {
    const body = await model.exportCsv()
    const url = URL.createObjectURL(new Blob([body], { type: 'text/csv;charset=utf-8' }))
    const link = document.createElement('a')
    link.href = url
    link.download = `黄金眼_${productName(requestedProduct)}_${title}_${today.value}.csv`
    link.click()
    setTimeout(() => URL.revokeObjectURL(url), 1000)
    notify(`${title}已导出。`)
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    exporting.value = false
  }
}
await model.ready
</script>
<template>
  <div class="page-stack">
    <PageHeading title="历史记录" description="回看每日报价与价格走势。">
      <v-btn variant="outlined" :loading="exporting" @click="exportHistory">
        <AppIcon :path="mdiDownload" class="mr-2" />
        导出{{ recordTitle }}
      </v-btn>
    </PageHeading>
    <ProductSelector v-model="product" />
    <GoldMarketPanel :product="product" :model="model" />
    <section class="panel">
      <div class="section-heading">
        <div>
          <h2>{{ recordTitle }}</h2>
          <p class="small muted">
            {{ product === PRODUCT_CODE ? '最近10次价格变化' : `${today} · 北京时间` }}
          </p>
        </div>
        <span class="small muted">
          共 {{ new Intl.NumberFormat('zh-CN').format(history?.total ?? 0) }} 条
        </span>
      </div>
      <v-alert v-if="listError" type="error" variant="tonal">
        记录暂时无法读取。
        <v-btn variant="text" @click="model.refresh()">重新读取</v-btn>
      </v-alert>
      <p v-else-if="listLoading && !history" class="muted" role="status">正在读取记录…</p>
      <template v-else-if="history?.rows.length">
        <div class="table-wrap" tabindex="0" :aria-label="`${recordTitle}，可横向滚动`">
          <table class="history-table">
            <caption class="sr-only">
              工行{{ productName(product) }}{{ recordTitle }}，价格单位元每克
            </caption>
            <thead>
              <tr>
                <th scope="col">报价时间</th>
                <th scope="col" class="numeric">
                  {{ product === PRODUCT_CODE ? '买入价' : '主动积存价' }}
                </th>
                <th scope="col" class="numeric">赎回价</th>
                <th scope="col" class="numeric">
                  {{ product === PRODUCT_CODE ? '价差' : '定投价' }}
                </th>
                <th scope="col">查询方式</th>
              </tr>
            </thead>
            <tbody>
              <tr v-for="row in history.rows" :key="row.id">
                <td>{{ formatTime(row.collectedAt) }}</td>
                <td class="numeric number">{{ formatPrice(row.buyPriceCents) }}</td>
                <td class="numeric number">{{ formatPrice(row.redeemPriceCents) }}</td>
                <td class="numeric number">
                  {{
                    formatPrice(
                      product === PRODUCT_CODE
                        ? row.buyPriceCents - row.redeemPriceCents
                        : row.regularPriceCents,
                    )
                  }}
                </td>
                <td class="muted">{{ row.source === 'manual' ? '手动查价' : '自动查价' }}</td>
              </tr>
            </tbody>
          </table>
        </div>
        <div v-if="pageCount > 1" class="pagination">
          <v-btn variant="text" :disabled="page <= 1" @click="page--">上一页</v-btn>
          <span>第 {{ page }} / {{ pageCount }} 页</span>
          <v-btn variant="text" :disabled="page >= pageCount" @click="page++">下一页</v-btn>
        </div>
      </template>
      <EmptyState
        v-else
        :title="product === PRODUCT_CODE ? '暂无历史报价' : '今天还没有查询记录'"
        description="成功查价后将在此显示。"
      />
    </section>
  </div>
</template>
