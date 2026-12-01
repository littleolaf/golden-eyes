<!-- 檔案功能：依產品分開快取低價買入、贖回、舊規則及觸發記錄；規則各自使用直排面板，頁首操作切換記錄，輪詢只讀本地介面。 -->
<script setup lang="ts">
import { mdiClose, mdiPencilOutline, mdiTrashCanOutline } from '@mdi/js'
import AlertDirectionCard from '../components/AlertDirectionCard.vue'
import { calendarDay } from '../../shared/dates'
import {
  formatPrice,
  formatTime,
  notificationLabels,
  parsePriceInput,
  priceTypeLabel,
  ruleConditionLabel,
} from '../../shared/format'
import { ruleSchema } from '../../shared/schemas'
import {
  PRODUCTS,
  type AlertMode,
  type AlertRule,
  type Condition,
  type NotificationEvent,
  type NotificationsResponse,
  type Overview,
  type PriceType,
  type ProductCode,
  type RuleUpdate,
} from '../../shared/types'

useHead({ title: '价格提醒 · 黄金眼' })
const { product } = useProductSelection()
const pages = reactive<Record<ProductCode, number>>({
  '080020000501': 1,
  '080020000521': 1,
})
const [overview, ruleResponses, eventResponses] = await Promise.all([
  useFetch<Overview>('/api/overview', { key: 'alerts-overview' }),
  Promise.all(
    PRODUCTS.map(({ code }) =>
      useFetch<AlertRule[]>('/api/alerts', {
        key: `alert-rules-${code}`,
        query: { product: code },
      }),
    ),
  ),
  Promise.all(
    PRODUCTS.map(({ code }) =>
      useFetch<NotificationsResponse>('/api/notifications', {
        key: `alert-events-${code}`,
        query: computed(() => ({ product: code, page: pages[code] })),
      }),
    ),
  ),
])
const { notify } = useFeedback()
const tab = ref<'rules' | 'events'>('rules')
const viewAnchor = ref<HTMLElement | null>(null)

/** 切換規則或記錄時，將焦點移到新面板，方便鍵盤使用者繼續操作。 */
async function showView(view: 'rules' | 'events') {
  tab.value = view
  await nextTick()
  viewAnchor.value?.focus()
}
const productIndex = computed(() => PRODUCTS.findIndex(({ code }) => code === product.value))
const rules = computed(() => ruleResponses[productIndex.value]!)
const events = computed(() => eventResponses[productIndex.value]!)
const monitor = computed(() =>
  overview.data.value?.products.find((item) => item.product === product.value),
)
const quote = computed(() => monitor.value?.quote)
const staleDay = computed(() =>
  quote.value?.activeDate && quote.value.activeDate !== calendarDay()
    ? quote.value.activeDate
    : null,
)
const mailReady = computed(() => overview.data.value?.settings.mailStatus?.configured)
const legacy = computed(
  () => rules.value.data.value?.filter((rule) => rule.mode === 'legacy') ?? [],
)
const directions = computed(() =>
  (['buy', 'redeem'] as const).map((priceType) => {
    const items = rules.value.data.value?.filter((rule) => rule.priceType === priceType) ?? []
    return {
      priceType,
      quoteCents:
        (priceType === 'buy' ? quote.value?.buyPriceCents : quote.value?.redeemPriceCents) ?? null,
      tracking: items.find((rule) => rule.mode === 'trailing'),
      alarms: items.filter((rule) => rule.mode === 'once'),
    }
  }),
)
const eventPage = computed({
  get: () => pages[product.value],
  set: (page: number) => {
    pages[product.value] = page
  },
})
const eventPages = computed(() => {
  const value = events.value.data.value
  return value ? Math.max(1, Math.ceil(value.total / value.pageSize)) : 1
})
const batches = computed(() => {
  const groups = new Map<string | number, NotificationEvent[]>()
  for (const item of events.value.data.value?.rows ?? []) {
    const key = item.deliveryBatchId ?? item.id
    const group = groups.get(key)
    if (group) group.push(item)
    else groups.set(key, [item])
  }
  return Array.from(groups, ([key, rows]) => ({ key, rows }))
})

/** 重新整理規則與觸發記錄，產品切換可即時使用各自的快取。 */
async function refresh() {
  await Promise.all([
    overview.refresh(),
    ...ruleResponses.map((item) => item.refresh()),
    ...eventResponses.map((item) => item.refresh()),
  ])
}
useVisiblePolling(refresh)

const editorOpen = ref(false)
const saving = ref(false)
const changing = ref(false)
const editError = ref('')
const deleting = ref<AlertRule | null>(null)
const confirmRetry = ref<NotificationEvent | null>(null)
const retrying = ref(false)
let editorTrigger: HTMLElement | null = null
const editor = reactive({
  id: null as number | null,
  mode: 'once' as AlertMode,
  product: product.value,
  priceType: 'buy' as PriceType,
  name: '',
  condition: 'lte' as Condition,
  amount: '',
  min: '',
  max: '',
  enabled: true,
  completedAt: null as string | null,
})

const productItems = PRODUCTS.map(({ code, name }) => ({ title: name, value: code }))
const priceItems = computed(() =>
  (['buy', 'redeem'] as const).map((value) => ({
    title: priceTypeLabel(value, editor.product),
    value,
  })),
)
const conditionItems = [
  { title: '不高于', value: 'lte' },
  { title: '不低于', value: 'gte' },
  { title: '介于两者之间', value: 'between' },
]
const editorTitle = computed(() => {
  if (editor.mode === 'legacy') return '编辑原有规则'
  if (editor.mode === 'trailing') return editor.id ? '重设追踪基准' : '设置追踪基准'
  return editor.id ? '编辑一次性提醒' : '新增一次性提醒'
})
const editorQuote = computed(() => {
  const current = overview.data.value?.products.find(
    (item) => item.product === editor.product,
  )?.quote
  if (current?.activeDate && current.activeDate !== calendarDay()) return null
  return (editor.priceType === 'buy' ? current?.buyPriceCents : current?.redeemPriceCents) ?? null
})
const pricePreview = computed(() => {
  const operator =
    editor.mode === 'trailing'
      ? editor.priceType === 'buy'
        ? '<'
        : '>'
      : editor.priceType === 'buy'
        ? '≤'
        : '≥'
  const value = parsePriceInput(editor.amount)
  return `${priceTypeLabel(editor.priceType, editor.product)} ${operator} ${value === null ? '—' : '¥' + formatPrice(value)}`
})
const currentlyReached = computed(() => {
  const amount = parsePriceInput(editor.amount)
  if (amount === null || editorQuote.value === null) return false
  return editor.priceType === 'buy' ? editorQuote.value <= amount : editorQuote.value >= amount
})

/** 從方向卡帶入產品及價種；保留發起控制項，以便關閉編輯器後回復焦點。 */
function openEditor(mode: AlertMode, priceType: PriceType, rule?: AlertRule) {
  editorTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  const value = mode === 'trailing' ? rule?.referenceCents : rule?.thresholdCents
  Object.assign(editor, {
    id: rule?.id ?? null,
    mode,
    product: rule?.product ?? product.value,
    priceType,
    name: rule?.name ?? '',
    condition: rule?.condition ?? 'lte',
    amount: value == null ? '' : (value / 100).toFixed(2),
    min: rule?.minCents == null ? '' : (rule.minCents / 100).toFixed(2),
    max: rule?.maxCents == null ? '' : (rule.maxCents / 100).toFixed(2),
    enabled: rule?.enabled ?? true,
    completedAt: rule?.completedAt ?? null,
  })
  editError.value = ''
  editorOpen.value = true
}

function restoreFocus() {
  editorTrigger?.focus()
  editorTrigger = null
}

/** 儲存明確的基準或目標修改。既有規則以原本格式校驗與提交。 */
async function saveEditor() {
  editError.value = ''
  const amount = parsePriceInput(editor.amount)
  const url = editor.id ? `/api/alerts/${editor.id}` : '/api/alerts'
  let body: Record<string, unknown>
  if (editor.mode === 'legacy') {
    const checked = ruleSchema.safeParse({
      product: editor.product,
      name: editor.name,
      enabled: editor.enabled,
      priceType: editor.priceType,
      condition: editor.condition,
      ...(editor.condition === 'between'
        ? { minCents: parsePriceInput(editor.min), maxCents: parsePriceInput(editor.max) }
        : { thresholdCents: amount }),
    })
    if (!checked.success) {
      editError.value = checked.error.issues[0]?.message ?? '请检查提醒条件。'
      return
    }
    body = checked.data
  } else {
    if (amount === null) {
      editError.value = '请输入大于零的价格，最多两位小数。'
      return
    }
    body = editor.id
      ? { thresholdCents: amount }
      : {
          product: editor.product,
          priceType: editor.priceType,
          mode: editor.mode,
          thresholdCents: amount,
        }
  }
  saving.value = true
  try {
    await $fetch(url, { method: editor.id ? 'PATCH' : 'POST', body })
    editorOpen.value = false
    notify(editor.mode === 'trailing' ? '追踪基准已保存。' : '提醒已保存。')
    await refresh()
  } catch (error) {
    editError.value = errorMessage(error)
  } finally {
    saving.value = false
  }
}

/** 啟停及再次啟用不改動已保存的目標或追蹤基準。 */
async function changeRule(rule: AlertRule, update: RuleUpdate) {
  if (changing.value) return
  changing.value = true
  try {
    await $fetch(`/api/alerts/${rule.id}`, { method: 'PATCH', body: update })
    await refresh()
    notify('enabled' in update && !update.enabled ? '提醒已暂停。' : '提醒已启用。')
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    changing.value = false
  }
}

/** 由追蹤編輯器開啟刪除確認；先關閉編輯層再顯示確認。 */
function promptTrackingRemoval() {
  const rule = rules.value.data.value?.find((item) => item.id === editor.id)
  if (!rule) return
  editorOpen.value = false
  deleting.value = rule
}

async function removeRule() {
  if (!deleting.value || changing.value) return
  changing.value = true
  try {
    await $fetch(`/api/alerts/${deleting.value.id}`, { method: 'DELETE' })
    deleting.value = null
    await refresh()
    notify('提醒已删除。')
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    changing.value = false
  }
}

/** 每批只提供一個補寄動作，確認後交由服務端處理同批事件。 */
function retryCandidate(rows: NotificationEvent[]) {
  if (!mailReady.value || rows.some((row) => row.status === 'sent' || row.status === 'sending'))
    return
  return rows.find(
    (row) =>
      ['failed', 'uncertain', 'not_configured'].includes(row.status) &&
      rules.value.data.value?.some((rule) => rule.id === row.ruleId && rule.enabled),
  )
}
function requestRetry(rows: NotificationEvent[]) {
  const item = retryCandidate(rows)
  if (!item) return
  if (rows.some((row) => row.status === 'uncertain')) confirmRetry.value = item
  else void retry(item)
}
async function retry(item: NotificationEvent) {
  if (retrying.value) return
  retrying.value = true
  try {
    await $fetch(`/api/notifications/${item.id}/retry`, { method: 'POST', body: {} })
    confirmRetry.value = null
    await events.value.refresh()
    notify('已将这封邮件加入补寄队列。')
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    retrying.value = false
  }
}
const referenceLabels = { legacy: '上次比较价', trailing: '原追踪基准', once: '目标价' } as const
</script>

<template>
  <div class="page-stack">
    <PageHeading title="价格提醒">
      <button
        type="button"
        class="manage-text-button alert-view-action"
        @click="showView(tab === 'rules' ? 'events' : 'rules')"
      >
        {{ tab === 'rules' ? '查看触发记录' : '返回提醒规则' }}
      </button>
    </PageHeading>

    <div class="alert-context">
      <ProductSelector v-model="product" />
      <div class="alert-context-details">
        <p v-if="tab === 'rules'" class="small muted">
          {{
            staleDay
              ? '行情日期 ' + staleDay
              : monitor?.monitor.lastSuccessAt
                ? '查价 ' + formatTime(monitor.monitor.lastSuccessAt, true)
                : '等待报价'
          }}
        </p>
        <NuxtLink v-if="mailReady === false" class="manage-text-button" to="/settings#mail">
          配置邮件通知
        </NuxtLink>
      </div>
    </div>

    <div
      v-if="tab === 'rules'"
      ref="viewAnchor"
      class="page-stack"
      role="region"
      tabindex="-1"
      aria-label="提醒规则"
      :aria-busy="rules.status.value === 'pending' && !rules.data.value"
    >
      <v-alert v-if="rules.error.value" type="error" variant="tonal">
        无法读取价格提醒。
        <button type="button" class="manage-text-button" @click="rules.refresh()">重新读取</button>
      </v-alert>

      <AlertDirectionCard
        v-for="direction in directions"
        :key="direction.priceType"
        v-bind="direction"
        :product="product"
        :busy="changing"
        :unavailable="!rules.data.value"
        @track="openEditor('trailing', direction.priceType, direction.tracking)"
        @add="openEditor('once', direction.priceType)"
        @edit="openEditor('once', $event.priceType, $event)"
        @toggle="changeRule($event, { enabled: !$event.enabled })"
        @rearm="changeRule($event, { rearm: true })"
        @remove="deleting = $event"
      />

      <details v-if="legacy.length" class="panel manage-legacy">
        <summary>
          原有规则
          <span class="muted number">{{ legacy.length }}</span>
        </summary>
        <ul class="alert-alarm-list">
          <li v-for="rule in legacy" :key="rule.id" class="alert-alarm-item">
            <div>
              <strong>{{ rule.name }}</strong>
              <p class="muted small">
                {{ priceTypeLabel(rule.priceType, rule.product) }} ·
                {{ ruleConditionLabel(rule) }}
              </p>
            </div>
            <div class="manage-actions">
              <button
                type="button"
                role="switch"
                class="manage-switch"
                :aria-checked="rule.enabled"
                :aria-label="rule.name"
                :disabled="changing"
                @click="changeRule(rule, { enabled: !rule.enabled })"
              >
                <span />
              </button>
              <button
                type="button"
                class="manage-icon-button"
                aria-label="编辑原有规则"
                :disabled="changing"
                @click="openEditor('legacy', rule.priceType, rule)"
              >
                <AppIcon :path="mdiPencilOutline" :size="17" />
              </button>
              <button
                type="button"
                class="manage-icon-button"
                aria-label="删除原有规则"
                :disabled="changing"
                @click="deleting = rule"
              >
                <AppIcon :path="mdiTrashCanOutline" :size="17" />
              </button>
            </div>
          </li>
        </ul>
      </details>
    </div>

    <section v-else ref="viewAnchor" class="panel alert-events" tabindex="-1" aria-label="触发记录">
      <h2>触发记录</h2>
      <v-alert v-if="events.error.value" type="error" variant="tonal">
        无法读取触发记录。
        <button type="button" class="manage-text-button" @click="events.refresh()">重新读取</button>
      </v-alert>
      <p
        v-else-if="!events.data.value && events.status.value === 'pending'"
        role="status"
        class="muted"
      >
        正在读取触发记录…
      </p>
      <p v-else-if="batches.length === 0" class="muted">暂无触发记录。</p>
      <article v-for="batch in batches" :key="batch.key" class="alert-event-batch">
        <header>
          <time :datetime="batch.rows[0]!.collectedAt">
            {{ formatTime(batch.rows[0]!.collectedAt) }}
          </time>
          <span v-if="batch.rows.length > 1" class="small muted">
            {{ batch.rows.length }} 条触发 · 同一封邮件
          </span>
          <button
            v-if="retryCandidate(batch.rows)"
            class="manage-button"
            type="button"
            :disabled="retrying"
            @click="requestRetry(batch.rows)"
          >
            补寄邮件
          </button>
        </header>
        <div v-for="event in batch.rows" :key="event.id" class="alert-event-row">
          <div>
            <h3>{{ event.ruleName }}</h3>
            <p v-if="event.ruleMode === 'legacy'" class="muted small">{{ event.conditionLabel }}</p>
            <p class="muted small">
              {{ referenceLabels[event.ruleMode] }} {{ formatPrice(event.previousPriceCents) }} ·
              {{ priceTypeLabel(event.priceType, event.product) }}
              <strong>{{ formatPrice(event.priceCents) }}</strong>
              元/克
            </p>
          </div>
          <div>
            <span class="manage-state" :data-active="event.status === 'sent'">
              {{ notificationLabels[event.status] }}
            </span>
            <p v-if="event.attemptCount > 1" class="muted small">
              本轮尝试 {{ event.attemptCount }} 次
            </p>
            <p v-if="event.nextAttemptAt" class="muted small">
              下次重试 {{ formatTime(event.nextAttemptAt, true) }}
            </p>
            <p v-if="event.lastError" class="muted small">{{ event.lastError }}</p>
          </div>
        </div>
      </article>
      <v-pagination
        v-if="eventPages > 1"
        v-model="eventPage"
        :length="eventPages"
        :total-visible="5"
        density="comfortable"
      />
    </section>

    <v-dialog
      v-model="editorOpen"
      content-class="manage-editor-position"
      :persistent="saving"
      aria-labelledby="alert-editor-title"
      @after-leave="restoreFocus"
    >
      <v-card class="manage-editor-panel" elevation="0">
        <header class="manage-editor-heading">
          <div>
            <h2 id="alert-editor-title">{{ editorTitle }}</h2>
            <p v-if="editor.mode !== 'legacy'" class="muted small">
              {{ productItems.find((item) => item.value === editor.product)?.title }} ·
              {{ priceTypeLabel(editor.priceType, editor.product) }}
            </p>
          </div>
          <button
            class="manage-icon-button"
            type="button"
            aria-label="关闭编辑"
            :disabled="saving"
            @click="editorOpen = false"
          >
            <AppIcon :path="mdiClose" :size="20" />
          </button>
        </header>
        <form class="manage-editor-form" @submit.prevent="saveEditor">
          <div v-if="editor.mode === 'legacy'" class="manage-field-grid">
            <v-text-field v-model="editor.name" label="提醒名称" hide-details="auto" />
            <v-select
              v-model="editor.product"
              label="产品"
              :items="productItems"
              hide-details="auto"
            />
            <v-select
              v-model="editor.priceType"
              label="监控价格"
              :items="priceItems"
              hide-details="auto"
            />
            <v-select
              v-model="editor.condition"
              label="条件"
              :items="conditionItems"
              hide-details="auto"
            />
          </div>
          <div
            v-if="editor.mode === 'legacy' && editor.condition === 'between'"
            class="manage-field-grid"
          >
            <v-text-field
              v-model="editor.min"
              label="区间下限"
              suffix="元/克"
              inputmode="decimal"
              hide-details="auto"
            />
            <v-text-field
              v-model="editor.max"
              label="区间上限"
              suffix="元/克"
              inputmode="decimal"
              hide-details="auto"
            />
          </div>
          <template v-else>
            <div v-if="editor.mode !== 'legacy'" class="manage-rule-preview" aria-live="polite">
              <strong class="number">{{ pricePreview }}</strong>
              <p class="small muted">
                {{
                  editor.mode === 'trailing'
                    ? '每次查到新价并突破基准时，通知并更新基准。'
                    : editor.completedAt
                      ? '保存目标价后，可再次启用这条提醒。'
                      : currentlyReached
                        ? '当前已达标，下次有效查价仍达标时提醒。'
                        : '下次查价达标时提醒一次。'
                }}
              </p>
            </div>
            <v-text-field
              v-model="editor.amount"
              :label="editor.mode === 'trailing' ? '追踪基准' : '目标价'"
              suffix="元/克"
              inputmode="decimal"
              hide-details="auto"
              :autofocus="editor.mode !== 'legacy'"
            />
          </template>
          <v-alert v-if="editError" type="error" variant="tonal" role="alert">
            {{ editError }}
          </v-alert>
          <footer class="manage-editor-actions">
            <button
              v-if="editor.mode === 'trailing' && editor.id"
              class="manage-text-button manage-delete-tracking"
              type="button"
              :disabled="saving"
              @click="promptTrackingRemoval"
            >
              删除追踪
            </button>
            <button
              class="manage-text-button"
              type="button"
              :disabled="saving"
              @click="editorOpen = false"
            >
              取消
            </button>
            <v-btn type="submit" color="primary" rounded="pill" :loading="saving">
              {{ editor.mode === 'trailing' ? '保存基准' : '保存提醒' }}
            </v-btn>
          </footer>
        </form>
      </v-card>
    </v-dialog>

    <v-dialog
      :model-value="!!deleting"
      :persistent="changing"
      max-width="420"
      aria-labelledby="delete-alert-title"
      @update:model-value="!$event && (deleting = null)"
    >
      <v-card class="manage-confirm" elevation="0">
        <h2 id="delete-alert-title">删除提醒</h2>
        <p class="muted">
          删除「{{ deleting?.name }}」并取消该规则尚未发送的通知。触发记录会保留。
        </p>
        <div class="manage-editor-actions">
          <button
            class="manage-text-button"
            type="button"
            :disabled="changing"
            @click="deleting = null"
          >
            取消
          </button>
          <v-btn color="error" rounded="pill" :loading="changing" @click="removeRule">
            删除提醒
          </v-btn>
        </div>
      </v-card>
    </v-dialog>

    <v-dialog
      :model-value="!!confirmRetry"
      :persistent="retrying"
      max-width="420"
      aria-labelledby="retry-alert-title"
      @update:model-value="!$event && (confirmRetry = null)"
    >
      <v-card class="manage-confirm" elevation="0">
        <h2 id="retry-alert-title">确认补寄</h2>
        <p class="muted">这封邮件可能已发送。请先检查收件箱和垃圾邮件，以免收到重复邮件。</p>
        <div class="manage-editor-actions">
          <button
            class="manage-text-button"
            type="button"
            :disabled="retrying"
            @click="confirmRetry = null"
          >
            取消
          </button>
          <v-btn
            color="primary"
            rounded="pill"
            :loading="retrying"
            @click="confirmRetry && retry(confirmRetry)"
          >
            补寄邮件
          </v-btn>
        </div>
      </v-card>
    </v-dialog>
  </div>
</template>
