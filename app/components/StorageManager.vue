<!-- 檔案功能：在獨立設定面板顯示空間及日歸檔；按產品的明細與清理控制集中於可展開的維護區，清理前預覽並確認。相關檔案：storage API。 -->
<script setup lang="ts">
import { mdiDatabaseOutline, mdiTrashCanOutline, mdiRefresh, mdiClose } from '@mdi/js'
import {
  PRODUCTS,
  type StorageStats,
  type HistoryCleanupFilter,
  type HistoryCleanupPreview,
  type HistoryCleanupResult,
} from '../../shared/types'
import { cleanupPreviewSchema } from '../../shared/schemas'
import { formatBytes, formatTime, productName } from '../../shared/format'
import { calendarDay } from '../../shared/dates'
const { product } = useProductSelection()
const { notify } = useFeedback()
const storage = await useFetch<StorageStats>('/api/storage')
const filter = reactive<HistoryCleanupFilter>({
  product: product.value,
  before: '',
  includeCompletedNotifications: false,
})
const products = [
  { title: '全部产品', value: 'all' },
  ...PRODUCTS.map(({ code, name }) => ({ title: name, value: code })),
]
const today = calendarDay()
const preview = shallowRef<HistoryCleanupPreview | null>(null)
const previewing = ref(false)
const cleaning = ref(false)
const compacting = ref(false)
const dialog = ref(false)
const error = ref('')
const confirmed = ref(false)
const busy = computed(() => previewing.value || cleaning.value || compacting.value)
const count = (value: number) => new Intl.NumberFormat('zh-CN').format(value)
useVisiblePolling(() => (busy.value ? Promise.resolve() : storage.refresh()))
watch(filter, () => {
  preview.value = null
  confirmed.value = false
  dialog.value = false
})
/** 預覽只讀取資料；清理按鈕須待數量明確且使用者確認後才啟用。 */
async function previewCleanup() {
  error.value = ''
  const checked = cleanupPreviewSchema.safeParse(filter)
  if (!checked.success) {
    error.value = checked.error.issues[0]?.message ?? '请检查清理范围。'
    return
  }
  previewing.value = true
  try {
    preview.value = await $fetch<HistoryCleanupPreview>('/api/storage/preview', {
      method: 'POST',
      body: checked.data,
    })
    confirmed.value = false
    dialog.value = true
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    previewing.value = false
  }
}
/** 提交已展示的範圍與數量；資料變動則要求重新預覽，失敗保留輸入。 */
async function cleanupHistory() {
  if (!preview.value || !confirmed.value || cleaning.value) return
  cleaning.value = true
  error.value = ''
  try {
    const result = await $fetch<HistoryCleanupResult>('/api/storage/history', {
      method: 'DELETE',
      body: {
        product: preview.value.product,
        before: preview.value.before,
        includeCompletedNotifications: preview.value.includeCompletedNotifications,
        confirmed: true,
        expectedQuoteCount: preview.value.quoteCount,
        expectedNotificationCount: preview.value.notificationCount,
      },
    })
    storage.data.value = result.stats
    // 清理成功后使历史、走势和通知缓存失效，保留当前邮件与采集表单的输入。
    clearNuxtData((key) =>
      /^(gold-records|gold-chart|history-list|history-chart|monitor-chart|alert-events)-/.test(key),
    )
    dialog.value = false
    preview.value = null
    notify(
      `已清理 ${count(result.deletedQuoteCount)} 条报价、${count(result.deletedNotificationCount)} 条提醒记录。`,
    )
  } catch (failure) {
    error.value = errorMessage(failure)
    dialog.value = false
    preview.value = null
  } finally {
    cleaning.value = false
  }
}
async function compactStorage() {
  compacting.value = true
  error.value = ''
  try {
    storage.data.value = await $fetch<StorageStats>('/api/storage/compact', {
      method: 'POST',
      body: {},
    })
    notify('存储已整理，数据记录保持不变。')
  } catch (failure) {
    error.value = errorMessage(failure)
  } finally {
    compacting.value = false
  }
}
</script>
<template>
  <section id="storage" class="panel settings-storage">
    <div class="storage-heading">
      <h2>数据管理</h2>
      <v-btn
        variant="text"
        class="icon-button"
        aria-label="更新数据占用"
        :disabled="busy"
        @click="storage.refresh()"
      >
        <AppIcon :path="mdiRefresh" :size="18" />
      </v-btn>
    </div>
    <v-alert v-if="storage.error.value" type="error" variant="tonal">
      数据占用暂时无法读取，请稍后重新读取。
    </v-alert>
    <div class="storage-stats" :aria-busy="storage.status.value === 'pending'">
      <div>
        <span class="small muted">总占用</span>
        <p class="storage-value number">
          {{ storage.data.value ? formatBytes(storage.data.value.totalBytes) : '—' }}
        </p>
      </div>
      <div>
        <span class="small muted">明细</span>
        <p class="storage-value number">
          {{ storage.data.value ? `${count(storage.data.value.quoteCount)} 条` : '—' }}
        </p>
      </div>
      <div>
        <span class="small muted">归档</span>
        <p class="storage-value number">
          {{ storage.data.value ? `${count(storage.data.value.archiveCount)} 天` : '—' }}
        </p>
      </div>
    </div>
    <details class="manage-maintenance">
      <summary>数据维护</summary>
      <p class="small muted">
        可复用空间 {{ storage.data.value ? formatBytes(storage.data.value.reusableBytes) : '—' }}。
      </p>
      <div class="storage-products">
        <div
          v-for="item in storage.data.value?.products ?? []"
          :key="item.product"
          class="storage-product"
        >
          <div>
            <strong>{{ productName(item.product) }}</strong>
            <span class="small muted">
              {{ count(item.count) }} 条明细 · {{ count(item.archiveCount) }} 个归档日
            </span>
          </div>
          <p class="small muted">
            {{
              item.oldestAt
                ? `${formatTime(item.oldestAt)} 至 ${formatTime(item.newestAt)}`
                : '还没有历史记录'
            }}
          </p>
        </div>
      </div>
      <form class="storage-cleanup" @submit.prevent="previewCleanup">
        <h3>清理明细</h3>
        <div class="form-grid">
          <v-select
            v-model="filter.product"
            label="清理产品"
            :items="products"
            :disabled="busy"
            hide-details="auto"
          />
          <DateField v-model="filter.before" label="清理此日期之前" :max="today" :disabled="busy" />
        </div>
        <v-checkbox
          v-model="filter.includeCompletedNotifications"
          label="同时清理已发送或已取消的提醒记录"
          :disabled="busy"
          color="primary"
          hide-details
        />
        <p class="small muted">
          所选日期当天会保留。清理仅移除明细，最新报价、日归档、提醒价格快照、规则和设置均保留。
        </p>
        <v-alert v-if="error" type="error" variant="tonal" role="alert">{{ error }}</v-alert>
        <div class="inline-actions">
          <v-btn
            type="submit"
            variant="outlined"
            :loading="previewing"
            :disabled="busy || !storage.data.value"
          >
            <AppIcon :path="mdiTrashCanOutline" class="mr-2" />
            预览清理
          </v-btn>
        </div>
      </form>
      <div class="storage-maintenance">
        <div>
          <h3>整理存储</h3>
          <p class="small muted">
            清理后的空间可继续使用。需要缩小文件时再整理，可能需要短暂等待。
          </p>
        </div>
        <v-btn
          variant="outlined"
          :loading="compacting"
          :disabled="busy || !storage.data.value"
          @click="compactStorage"
        >
          <AppIcon :path="mdiDatabaseOutline" class="mr-2" />
          整理存储
        </v-btn>
      </div>
    </details>
    <v-dialog
      v-model="dialog"
      max-width="520"
      :persistent="cleaning"
      aria-labelledby="cleanup-title"
    >
      <v-card rounded="xl" class="dialog-body cleanup-dialog">
        <div class="section-heading">
          <h2 id="cleanup-title">确认清理历史</h2>
          <v-btn
            variant="text"
            class="icon-button"
            aria-label="关闭清理预览"
            :disabled="cleaning"
            @click="dialog = false"
          >
            <AppIcon :path="mdiClose" />
          </v-btn>
        </div>
        <template v-if="preview">
          <p>
            {{ preview.product === 'all' ? '全部产品' : productName(preview.product) }} ·
            {{ preview.before }} 之前
          </p>
          <p class="mt-4">
            将清理 {{ count(preview.quoteCount) }} 条报价、{{ count(preview.notificationCount) }}
            条提醒记录。
          </p>
          <p class="small muted mt-2">
            另有
            {{ count(preview.protectedQuoteCount) }}
            条报价因属于最新报价、包含保留日期的观察或关联提醒而保留。
          </p>
          <v-checkbox
            v-model="confirmed"
            label="我确认清理以上记录，清理后无法恢复"
            :disabled="cleaning || !(preview.quoteCount + preview.notificationCount)"
            color="primary"
            hide-details
          />
          <p v-if="!(preview.quoteCount + preview.notificationCount)" class="small muted">
            没有可清理的记录，请调整日期或产品。
          </p>
        </template>
        <div class="form-footer mt-6">
          <v-btn variant="text" :disabled="cleaning" @click="dialog = false">取消</v-btn>
          <v-btn color="error" :disabled="!confirmed" :loading="cleaning" @click="cleanupHistory">
            确认清理
          </v-btn>
        </div>
      </v-card>
    </v-dialog>
  </section>
</template>
