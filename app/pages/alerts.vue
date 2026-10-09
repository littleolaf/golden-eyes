<!-- 文件功能：新增、修改、启停提醒及查看触发记录；区间包含两端，发送不确定时先提示确认收件再补寄。 -->
<script setup lang="ts">
import { mdiPlus, mdiPencilOutline, mdiTrashCanOutline } from '@mdi/js'
import type {
  AlertRule,
  NotificationsResponse,
  NotificationEvent,
  PriceType,
  Condition,
  ProductCode,
} from '../../shared/types'
import { PRODUCTS } from '../../shared/types'
import {
  formatPrice,
  formatTime,
  parsePriceInput,
  priceTypeLabel,
  ruleConditionLabel,
  notificationLabels,
  productName,
} from '../../shared/format'
import { ruleSchema } from '../../shared/schemas'
useHead({ title: '价格提醒 · 黄金眼' })
const { product } = useProductSelection()
const rules = await useFetch<AlertRule[]>('/api/alerts', { query: { product } })
const eventPage = ref(1)
const events = await useFetch<NotificationsResponse>('/api/notifications', {
  query: { product, page: eventPage },
})
const { notify } = useFeedback()
useVisiblePolling(async () => {
  await Promise.all([rules.refresh(), events.refresh()])
})
const dialog = ref(false)
const saving = ref(false)
const deleting = ref<AlertRule | null>(null)
const confirming = ref<NotificationEvent | null>(null)
const busyRule = ref<number | null>(null)
const busyEvent = ref<number | null>(null)
const formError = ref('')
const fieldErrors = ref<Record<string, string>>({})
const form = reactive({
  product: product.value as ProductCode,
  id: null as number | null,
  name: '',
  priceType: 'buy' as PriceType,
  condition: 'lte' as Condition,
  threshold: '',
  min: '',
  max: '',
  enabled: true,
})
watch(product, () => {
  eventPage.value = 1
})
const productItems = PRODUCTS.map((item) => ({ title: item.name, value: item.code }))
const visibleRules = computed(() =>
  rules.data.value?.filter((rule) => rule.product === product.value),
)
const selectedEvents = computed(() =>
  events.data.value?.product === product.value ? events.data.value : null,
)
const visibleEvents = computed(() => selectedEvents.value?.rows)
const priceItems = [
  { title: '买入价', value: 'buy' },
  { title: '赎回价', value: 'redeem' },
]
const conditionItems = [
  { title: '高价提醒（不低于）', value: 'gte' },
  { title: '低价提醒（不高于）', value: 'lte' },
  { title: '区间提醒（包含两端）', value: 'between' },
]
function openRule(rule?: AlertRule) {
  Object.assign(form, {
    product: rule?.product ?? product.value,
    id: rule?.id ?? null,
    name: rule?.name ?? '',
    priceType: rule?.priceType ?? 'buy',
    condition: rule?.condition ?? 'lte',
    threshold: rule?.thresholdCents ? (rule.thresholdCents / 100).toFixed(2) : '',
    min: rule?.minCents ? (rule.minCents / 100).toFixed(2) : '',
    max: rule?.maxCents ? (rule.maxCents / 100).toFixed(2) : '',
    enabled: rule?.enabled ?? true,
  })
  formError.value = ''
  fieldErrors.value = {}
  dialog.value = true
}
/** 表单直接换算为整数分并复用后端校验；失败不关闭对话框，不清空用户输入。 */
async function saveRule() {
  fieldErrors.value = {}
  formError.value = ''
  const input = {
    product: form.product,
    name: form.name,
    priceType: form.priceType,
    condition: form.condition,
    enabled: form.enabled,
    ...(form.condition === 'between'
      ? { minCents: parsePriceInput(form.min), maxCents: parsePriceInput(form.max) }
      : { thresholdCents: parsePriceInput(form.threshold) }),
  }
  const checked = ruleSchema.safeParse(input)
  if (!checked.success) {
    for (const issue of checked.error.issues) {
      const key = String(issue.path[0])
      fieldErrors.value[key] = /[\u4e00-\u9fff]/.test(issue.message)
        ? issue.message
        : '请填写有效内容。'
    }
    formError.value = '请检查标出的内容。'
    return
  }
  saving.value = true
  try {
    await $fetch(form.id ? `/api/alerts/${form.id}` : '/api/alerts', {
      method: form.id ? 'PATCH' : 'POST',
      body: checked.data,
    })
    product.value = checked.data.product
    dialog.value = false
    notify('价格提醒已保存。')
    await rules.refresh()
  } catch (error) {
    formError.value = errorMessage(error)
  } finally {
    saving.value = false
  }
}
async function toggleRule(rule: AlertRule) {
  busyRule.value = rule.id
  try {
    await $fetch(`/api/alerts/${rule.id}`, { method: 'PATCH', body: { enabled: !rule.enabled } })
    notify(rule.enabled ? '提醒已停用，尚未发送的任务已取消。' : '提醒已启用，并建立新的比较起点。')
    await Promise.all([rules.refresh(), events.refresh()])
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    busyRule.value = null
  }
}
async function deleteRule() {
  if (!deleting.value) return
  saving.value = true
  try {
    await $fetch(`/api/alerts/${deleting.value.id}`, { method: 'DELETE', body: {} })
    deleting.value = null
    notify('提醒已删除，历史记录已保留。')
    await Promise.all([rules.refresh(), events.refresh()])
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    saving.value = false
  }
}
async function retryEvent(event: NotificationEvent) {
  busyEvent.value = event.id
  try {
    await $fetch(`/api/notifications/${event.id}/retry`, { method: 'POST', body: {} })
    confirming.value = null
    notify('已加入补寄队列。')
    await events.refresh()
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    busyEvent.value = null
  }
}
const retryable = (event: NotificationEvent) =>
  ['failed', 'uncertain', 'not_configured'].includes(event.status) &&
  rules.data.value?.some((rule) => rule.id === event.ruleId && rule.enabled)
function requestRetry(event: NotificationEvent) {
  if (event.status === 'uncertain') confirming.value = event
  else void retryEvent(event)
}
</script>
<template>
  <div class="page-stack">
    <PageHeading title="价格提醒" description="设定价格条件，变化达标时通过邮件通知。">
      <v-btn color="primary" @click="openRule()">
        <AppIcon :path="mdiPlus" class="mr-2" />
        新增提醒
      </v-btn>
    </PageHeading>
    <ProductSelector v-model="product" />
    <v-alert v-if="rules.error.value" type="error" variant="tonal">
      无法读取价格提醒，请检查网络后重试。
      <v-btn variant="text" @click="rules.refresh()">重新读取</v-btn>
    </v-alert>
    <div
      v-if="rules.status.value === 'pending' && !visibleRules?.length"
      class="panel"
      role="status"
    >
      正在读取提醒…
    </div>
    <div v-else-if="visibleRules?.length" class="rule-list">
      <article
        v-for="rule in visibleRules"
        :key="rule.id"
        :class="['panel', 'rule-row', { disabled: !rule.enabled }]"
      >
        <div>
          <h2>{{ rule.name }}</h2>
          <p class="rule-description">
            {{ productName(rule.product) }} · {{ priceTypeLabel(rule.priceType) }} ·
            {{ ruleConditionLabel(rule) }}
          </p>
          <span class="small muted">
            {{ rule.enabled ? '已启用' : '已停用' }}
            <template v-if="rule.lastTriggeredAt">
              · 最近触发 {{ formatTime(rule.lastTriggeredAt) }}
            </template>
          </span>
        </div>
        <div class="rule-actions">
          <v-switch
            :model-value="rule.enabled"
            :aria-label="`${rule.enabled ? '停用' : '启用'}${rule.name}`"
            color="primary"
            hide-details
            :loading="busyRule === rule.id"
            :disabled="busyRule !== null"
            @update:model-value="toggleRule(rule)"
          />
          <v-btn
            variant="text"
            class="icon-button"
            :aria-label="`编辑${rule.name}`"
            @click="openRule(rule)"
          >
            <AppIcon :path="mdiPencilOutline" />
          </v-btn>
          <v-btn
            variant="text"
            class="icon-button"
            :aria-label="`删除${rule.name}`"
            @click="deleting = rule"
          >
            <AppIcon :path="mdiTrashCanOutline" />
          </v-btn>
        </div>
      </article>
    </div>
    <section v-else class="panel">
      <EmptyState title="还没有价格提醒" description="添加高价、低价或区间条件，留意你关心的价格。">
        <v-btn variant="outlined" @click="openRule()">新增提醒</v-btn>
      </EmptyState>
    </section>
    <p class="muted small">
      新建、修改条件或重新启用时，以最新报价建立比较起点。只有所监控的价格变动且满足条件才触发；未配置邮件时会保留记录。
    </p>
    <section class="panel">
      <div class="section-heading">
        <div>
          <h2>触发记录</h2>
          <p>保留价格变化与每次邮件发送状态</p>
        </div>
      </div>
      <v-alert v-if="events.error.value" type="error" variant="tonal">
        触发记录暂时无法读取。
        <v-btn variant="text" @click="events.refresh()">重新读取</v-btn>
      </v-alert>
      <p
        v-else-if="events.status.value === 'pending' && !selectedEvents"
        role="status"
        class="muted"
      >
        正在读取记录…
      </p>
      <div v-else-if="visibleEvents?.length" class="event-list">
        <article v-for="event in visibleEvents" :key="event.id" class="event-row">
          <div>
            <h3>{{ event.ruleName }}</h3>
            <p class="muted small mt-2">
              {{ productName(event.product) }} · {{ formatTime(event.collectedAt) }} ·
              {{ priceTypeLabel(event.priceType) }} ·
              {{ event.conditionLabel }}
            </p>
            <p class="mt-2">
              <span class="number muted">{{ formatPrice(event.previousPriceCents) }}</span>
              <span class="muted">→</span>
              <strong class="number event-price">{{ formatPrice(event.priceCents) }}</strong>
              <span class="small muted">元/克</span>
            </p>
            <div class="event-status small">
              <span :class="{ 'event-error': ['failed', 'uncertain'].includes(event.status) }">
                {{ notificationLabels[event.status] }}
              </span>
              <span v-if="event.attemptCount" class="muted">
                本轮尝试 {{ event.attemptCount }} 次
              </span>
              <span v-if="event.nextAttemptAt" class="muted">
                下次重试 {{ formatTime(event.nextAttemptAt) }}
              </span>
            </div>
            <p v-if="event.lastError" class="event-error">{{ event.lastError }}</p>
          </div>
          <v-btn
            v-if="retryable(event)"
            variant="outlined"
            size="small"
            :loading="busyEvent === event.id"
            :disabled="busyEvent !== null"
            @click="requestRetry(event)"
          >
            手动补寄
          </v-btn>
        </article>
      </div>
      <EmptyState
        v-else
        title="还没有触发记录"
        description="所监控的价格发生变化并达标后，通知会显示在这里。"
      />
      <div v-if="(selectedEvents?.total ?? 0) > 30" class="pagination">
        <v-btn variant="text" :disabled="eventPage === 1" @click="eventPage--">上一页</v-btn>
        <span>第 {{ eventPage }} 页</span>
        <v-btn
          variant="text"
          :disabled="eventPage * 30 >= (selectedEvents?.total ?? 0)"
          @click="eventPage++"
        >
          下一页
        </v-btn>
      </div>
    </section>
    <v-dialog
      v-model="dialog"
      max-width="560"
      :persistent="saving"
      :aria-label="form.id ? '编辑价格提醒' : '新增价格提醒'"
    >
      <v-card rounded="xl" class="dialog-body">
        <h2>{{ form.id ? '编辑价格提醒' : '新增价格提醒' }}</h2>
        <form @submit.prevent="saveRule">
          <v-select
            v-model="form.product"
            label="黄金产品"
            :items="productItems"
            :error-messages="fieldErrors.product"
          />
          <v-text-field
            v-model="form.name"
            label="提醒名称"
            :error-messages="fieldErrors.name"
            maxlength="60"
          />
          <div class="form-grid">
            <v-select
              v-model="form.priceType"
              label="监控价格"
              :items="priceItems"
              :error-messages="fieldErrors.priceType"
            />
            <v-select v-model="form.condition" label="提醒条件" :items="conditionItems" />
          </div>
          <template v-if="form.condition === 'between'">
            <div class="form-grid">
              <v-text-field
                v-model="form.min"
                label="区间下限"
                suffix="元/克"
                inputmode="decimal"
                :error-messages="fieldErrors.minCents"
              />
              <v-text-field
                v-model="form.max"
                label="区间上限"
                suffix="元/克"
                inputmode="decimal"
                :error-messages="fieldErrors.maxCents"
              />
            </div>
            <p class="small muted mb-4">区间包含下限和上限。</p>
          </template>
          <v-text-field
            v-else
            v-model="form.threshold"
            label="价格门槛"
            suffix="元/克"
            inputmode="decimal"
            :error-messages="fieldErrors.thresholdCents"
          />
          <v-switch v-model="form.enabled" label="启用提醒" color="primary" hide-details />
          <v-alert v-if="formError" type="error" variant="tonal" class="mt-4" role="alert">
            {{ formError }}
          </v-alert>
          <div class="dialog-actions">
            <v-btn variant="text" :disabled="saving" @click="dialog = false">取消</v-btn>
            <v-btn type="submit" color="primary" :loading="saving">保存提醒</v-btn>
          </div>
        </form>
      </v-card>
    </v-dialog>
    <v-dialog
      :model-value="!!deleting"
      aria-label="删除价格提醒"
      max-width="460"
      :persistent="saving"
      @update:model-value="
        (value) => {
          if (!value) deleting = null
        }
      "
    >
      <v-card rounded="xl" class="dialog-body">
        <h2>删除价格提醒</h2>
        <p>删除“{{ deleting?.name }}”后，尚未发送的任务会取消，已有触发记录会保留。</p>
        <div class="dialog-actions">
          <v-btn variant="text" :disabled="saving" @click="deleting = null">取消</v-btn>
          <v-btn color="error" :loading="saving" @click="deleteRule">删除提醒</v-btn>
        </div>
      </v-card>
    </v-dialog>
    <v-dialog
      :model-value="!!confirming"
      aria-label="确认补寄邮件"
      max-width="480"
      @update:model-value="
        (value) => {
          if (!value) confirming = null
        }
      "
    >
      <v-card rounded="xl" class="dialog-body">
        <h2>确认后补寄</h2>
        <p>这封邮件可能已经发送。请先检查收件箱和垃圾邮件；再次补寄可能收到重复邮件。</p>
        <div class="dialog-actions">
          <v-btn variant="text" @click="confirming = null">取消</v-btn>
          <v-btn
            color="primary"
            :loading="busyEvent !== null"
            @click="confirming && retryEvent(confirming)"
          >
            已确认未收到，补寄
          </v-btn>
        </div>
      </v-card>
    </v-dialog>
  </div>
</template>
