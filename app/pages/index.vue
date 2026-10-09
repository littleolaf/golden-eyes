<!-- 文件功能：展示最后成功报价、采集状态及近七天走势；轮询只读后台，立即查价由用户明确触发。 -->
<script setup lang="ts">
import { mdiRefresh, mdiArrowRight } from '@mdi/js'
import type { Overview, HistoryResponse } from '../../shared/types'
import { formatPrice, formatTime, notificationLabels, productName } from '../../shared/format'
useHead({ title: '金价监控 · 黄金眼' })
const { product } = useProductSelection()
const {
  data: response,
  error,
  status,
  refresh,
} = await useFetch<Overview>('/api/overview', { query: { product } })
// 切换产品时不把旧产品报价显示在新产品名称下。
const data = computed(() => (response.value?.product === product.value ? response.value : null))
const chart = await useFetch<HistoryResponse>('/api/quotes/history', {
  query: { product, from: new Date(Date.now() - 7 * 86400000).toISOString(), view: 'chart' },
  lazy: true,
})
const selectedChart = computed(() =>
  chart.data.value?.product === product.value ? chart.data.value : null,
)
const { notify } = useFeedback()
const refreshing = ref(false)
const stateLabel = computed(() => {
  if (!data.value) return error.value ? '状态暂不可用' : '正在读取状态'
  if (data.value.monitor.isCollecting) return '正在查价'
  if (data.value.monitor.lastError) return '最近采集失败'
  if (!data.value.monitor.automaticCollectionAvailable) return '自动采集未启用'
  return data.value.monitor.active ? '监控运行中' : '监控已暂停'
})
useVisiblePolling(async () => {
  await Promise.all([refresh(), chart.refresh()])
})
/** 保留最后成功报价，失败只更新后台状态和中文提示。 */
async function refreshPrice() {
  if (refreshing.value || response.value?.monitor.collectionBusy) return
  refreshing.value = true
  try {
    const requestedProduct = product.value
    await $fetch('/api/quotes/refresh', { method: 'POST', body: { product: requestedProduct } })
    notify(`${productName(requestedProduct)}查价成功，已保存本次报价。`)
  } catch (failure) {
    notify(errorMessage(failure), true)
  } finally {
    await Promise.all([refresh(), chart.refresh()])
    refreshing.value = false
  }
}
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
    <v-alert v-if="data?.monitor.lastError" type="warning" variant="tonal">
      {{ data.monitor.lastError }}
      <span v-if="data.quote">当前保留最后一次成功报价。</span>
    </v-alert>
    <div class="quote-scene">
      <div class="quote-scene-art" aria-hidden="true" />
      <GlassSurface class="quote-panel" :displacement-scale="72" :blur="2.5" :corner-radius="28">
        <div class="quote-meta">
          <span>工商银行 · {{ productName(product) }}</span>
          <span
            :class="[
              'status-pill',
              {
                running: data?.monitor.active && !data?.monitor.lastError,
                issue: !!data?.monitor.lastError,
              },
            ]"
          >
            {{ stateLabel }}
          </span>
        </div>
        <div v-if="status === 'pending' && !data" class="empty-state" role="status">
          正在读取报价…
        </div>
        <template v-else-if="data?.quote">
          <div class="quote-prices">
            <div class="quote-price">
              <div class="quote-label">
                <i class="price-dot" />
                买入价
              </div>
              <p class="quote-value number">{{ formatPrice(data.quote.buyPriceCents) }}</p>
              <p class="quote-unit">元/克</p>
            </div>
            <div class="quote-price">
              <div class="quote-label">
                <i class="price-dot redeem" />
                赎回价
              </div>
              <p class="quote-value number">{{ formatPrice(data.quote.redeemPriceCents) }}</p>
              <p class="quote-unit">元/克</p>
            </div>
          </div>
          <div class="quote-bottom">
            <span>
              价差
              <strong class="number">
                {{ formatPrice(data.quote.buyPriceCents - data.quote.redeemPriceCents) }}
              </strong>
              元/克
            </span>
            <span>采集时间 {{ formatTime(data.quote.collectedAt) }}</span>
          </div>
          <div
            v-if="
              data.quote.regularPriceCents != null ||
              (data.quote.lowPriceCents != null && data.quote.highPriceCents != null)
            "
            class="quote-supplement small muted"
          >
            <span v-if="data.quote.regularPriceCents != null">
              定期积存价
              <strong class="number">{{ formatPrice(data.quote.regularPriceCents) }}</strong>
              元/克
            </span>
            <span v-if="data.quote.lowPriceCents != null && data.quote.highPriceCents != null">
              当日范围 {{ formatPrice(data.quote.lowPriceCents) }} 至
              {{ formatPrice(data.quote.highPriceCents) }} 元/克
            </span>
          </div>
        </template>
        <EmptyState
          v-else
          title="还没有报价"
          description="点击立即查价，获取并保存第一笔工行报价。"
        />
      </GlassSurface>
    </div>
    <div class="status-strip">
      <div class="status-detail">
        <span class="muted small">查价间隔</span>
        <p>{{ data?.settings.collectionIntervalMinutes ?? 1 }} 分钟</p>
      </div>
      <div class="status-detail">
        <span class="muted small">下次查价</span>
        <p>{{ data?.monitor.active ? formatTime(data.monitor.nextRunAt) : '自动采集未运行' }}</p>
      </div>
      <div class="status-detail">
        <span class="muted small">有效价格提醒</span>
        <p>
          {{ data?.enabledRuleCount ?? 0 }} 条
          <NuxtLink to="/alerts" class="muted small">查看提醒</NuxtLink>
        </p>
      </div>
    </div>
    <section class="panel">
      <div class="section-heading">
        <div>
          <h2>近期走势</h2>
          <p>最近七天的采集记录</p>
        </div>
        <NuxtLink to="/history" class="inline-actions small muted">
          查看历史
          <AppIcon :path="mdiArrowRight" :size="18" />
        </NuxtLink>
      </div>
      <div
        v-if="chart.status.value === 'pending' && !selectedChart"
        class="chart-placeholder"
        role="status"
      >
        正在读取走势…
      </div>
      <v-alert v-else-if="chart.error.value" type="error" variant="tonal">
        走势暂时无法读取，请稍后重试。
      </v-alert>
      <LazyPriceChart
        v-else-if="selectedChart?.rows.length"
        :key="product"
        :rows="selectedChart.rows"
      />
      <EmptyState v-else title="等待第一笔采集" description="开始查价后，价格走势会显示在这里。" />
    </section>
    <section v-if="data?.latestNotification" class="panel">
      <div class="section-heading">
        <h2>最近提醒</h2>
        <NuxtLink to="/alerts" class="small muted">查看全部</NuxtLink>
      </div>
      <h3>{{ data.latestNotification.ruleName }}</h3>
      <p class="muted small mt-2">
        {{ formatTime(data.latestNotification.createdAt) }} ·
        {{ notificationLabels[data.latestNotification.status] }}
      </p>
    </section>
    <p class="small muted">
      后台按设置间隔采集两种产品；立即查价更新当前选择。采集时间为黄金眼获取报价的时间，实际交易价格以银行页面为准。
    </p>
  </div>
</template>
