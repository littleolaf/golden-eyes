<!-- 檔案功能：雙產品最新報價、共用歷史行情圖表與最近提醒；保留既有報價及玻璃佈局。輸入為概覽與 useGoldHistory，輸出穩定的產品快取畫面；輪詢只讀本地 API。 -->
<script setup lang="ts">
import { mdiRefresh } from '@mdi/js'
import { PRODUCT_CODE, type Overview, type ProductCode } from '../../shared/types'
import { useGoldHistory } from '../composables/useGoldHistory'
import GoldMarketPanel from '../components/GoldMarketPanel.vue'
import { formatPrice, formatTime, notificationLabels, productName } from '../../shared/format'
useHead({ title: '金价监控 · 黄金眼' })
const { product } = useProductSelection()
const {
  data: response,
  error,
  status,
  refresh,
} = await useFetch<Overview>('/api/overview', { query: { product } })
const overviews = shallowRef<Partial<Record<ProductCode, Overview>>>({})
const snapshots = shallowRef<Partial<Record<ProductCode, Overview['products'][number]>>>({})
watch(
  response,
  (value) => {
    if (!value) return
    overviews.value = { ...overviews.value, [value.product]: value }
    snapshots.value = Object.fromEntries(value.products.map((item) => [item.product, item]))
  },
  { immediate: true },
)
const data = computed(() => overviews.value[product.value])
// 概览已包含两种产品的最后成功报价，切换时立即取对应数据，不借用另一金种的价格。
const snapshot = computed(() => snapshots.value[product.value])
const quote = computed(() => (snapshot.value ? snapshot.value.quote : data.value?.quote))
const monitor = computed(() => snapshot.value?.monitor ?? data.value?.monitor)
const market = useGoldHistory(product)
const { notify } = useFeedback()
const refreshing = ref(false)
const stateLabel = computed(() => {
  if (!monitor.value) return error.value ? '状态暂不可用' : '正在读取状态'
  if (monitor.value.isCollecting) return '正在查价'
  if (monitor.value.lastError) return '最近采集失败'
  if (!monitor.value.automaticCollectionAvailable) return '自动采集未启用'
  return monitor.value.active ? '监控运行中' : '监控已暂停'
})
/** 概覽與行情並行更新；保留面板及圖表實例，查價後同步讀取最新結果。 */
async function refreshData() {
  await Promise.all([refresh(), market.refresh()])
}
useVisiblePolling(async () => {
  await refresh()
})
/** 查價失敗保留最後成功報價，只更新狀態與中文提示。 */
async function refreshPrice() {
  if (refreshing.value || response.value?.monitor.collectionBusy) return
  refreshing.value = true
  try {
    const requestedProduct = product.value
    await $fetch('/api/quotes/refresh', { method: 'POST', body: { product: requestedProduct } })
    notify(`${productName(requestedProduct)}查价成功，监控状态已更新。`)
  } catch (failure) {
    notify(errorMessage(failure), true)
  } finally {
    await refreshData()
    refreshing.value = false
  }
}
await market.ready
</script>
<template>
  <div class="page-stack">
    <PageHeading title="金价监控" description="留意每一次价格变化。">
      <v-btn
        color="primary"
        :loading="refreshing || response?.monitor.collectionBusy"
        :disabled="refreshing || response?.monitor.collectionBusy"
        @click="refreshPrice"
      >
        <AppIcon :path="mdiRefresh" class="mr-2" />
        立即查价
      </v-btn>
    </PageHeading>
    <ProductSelector v-model="product" />
    <v-alert v-if="error" type="error" variant="tonal">
      无法读取监控状态，请检查网络后重试。
      <v-btn variant="text" @click="refresh()">重新读取</v-btn>
    </v-alert>
    <v-alert v-if="monitor?.lastError" type="warning" variant="tonal">
      {{ monitor.lastError }}
      <span v-if="quote">当前保留最后一次成功报价。</span>
    </v-alert>
    <section class="quote-stage" aria-label="最新金价" :aria-busy="status === 'pending' && !quote">
      <div class="quote-scene-art" aria-hidden="true" />
      <GlassSurface
        class="quote-panel"
        :corner-radius="28"
        :displacement-scale="32"
        :aberration-intensity="1.5"
        :blur="12"
        :elasticity="0"
      >
        <div class="quote-meta">
          <span>工商银行 · {{ productName(product) }}</span>
          <span
            :class="[
              'status-pill',
              {
                running: monitor?.active && !monitor?.lastError,
                issue: !!monitor?.lastError,
              },
            ]"
          >
            {{ stateLabel }}
          </span>
        </div>
        <div class="quote-prices">
          <div class="quote-price">
            <div class="quote-label">
              <i class="price-dot" />
              买入价
            </div>
            <p class="quote-value number">{{ formatPrice(quote?.buyPriceCents) }}</p>
            <p class="quote-unit">元/克</p>
          </div>
          <div class="quote-price">
            <div class="quote-label">
              <i class="price-dot redeem" />
              赎回价
            </div>
            <p class="quote-value number">{{ formatPrice(quote?.redeemPriceCents) }}</p>
            <p class="quote-unit">元/克</p>
          </div>
        </div>
        <div class="quote-bottom">
          <div class="quote-spread">
            <span v-if="product === PRODUCT_CODE">
              价差
              <strong class="number">
                {{ formatPrice(quote ? quote.buyPriceCents - quote.redeemPriceCents : null) }}
              </strong>
              元/克
            </span>
          </div>
          <span>最近查价 {{ formatTime(monitor?.lastSuccessAt ?? quote?.collectedAt) }}</span>
        </div>
        <div class="quote-supplement small muted">
          <span v-if="product === PRODUCT_CODE && quote">
            报价记录时间 {{ formatTime(quote.collectedAt) }}
          </span>
          <span v-if="quote?.regularPriceCents != null">
            定期积存价
            <strong class="number">{{ formatPrice(quote.regularPriceCents) }}</strong>
            元/克
          </span>
          <span v-if="quote?.lowPriceCents != null && quote.highPriceCents != null">
            当日范围 {{ formatPrice(quote.lowPriceCents) }} 至
            {{ formatPrice(quote.highPriceCents) }} 元/克
          </span>
          <span v-if="!quote" role="status">
            {{ status === 'pending' ? '正在读取报价…' : '还没有报价，请点击立即查价。' }}
          </span>
        </div>
      </GlassSurface>
    </section>
    <div class="status-strip">
      <div class="status-detail">
        <span class="muted small">查价间隔</span>
        <p>{{ response?.settings.collectionIntervalMinutes ?? 1 }} 分钟</p>
      </div>
      <div class="status-detail">
        <span class="muted small">下次查价</span>
        <p>{{ monitor?.active ? formatTime(monitor.nextRunAt) : '自动采集未运行' }}</p>
      </div>
      <div class="status-detail">
        <span class="muted small">有效价格提醒</span>
        <p>
          {{ data?.enabledRuleCount ?? '—' }} 条
          <NuxtLink to="/alerts" class="muted small">查看提醒</NuxtLink>
        </p>
      </div>
    </div>
    <GoldMarketPanel :product="product" :model="market" history-link />
    <section class="panel">
      <div class="section-heading">
        <h2>最近提醒</h2>
        <NuxtLink to="/alerts" class="small muted">查看全部</NuxtLink>
      </div>
      <div class="notification-summary">
        <template v-if="data?.latestNotification">
          <h3>{{ data.latestNotification.ruleName }}</h3>
          <p class="muted small mt-2">
            {{ formatTime(data.latestNotification.createdAt) }} ·
            {{ notificationLabels[data.latestNotification.status] }}
          </p>
        </template>
        <p v-else class="muted small" role="status">
          {{ status === 'pending' && !data ? '正在读取提醒…' : '当前产品还没有触发提醒。' }}
        </p>
      </div>
    </section>
    <p class="small muted">报价仅供参考，实际交易价格以银行页面为准。</p>
  </div>
</template>
