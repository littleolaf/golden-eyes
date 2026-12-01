<!-- 檔案功能：獨立呈現買入或贖回面板，依產品、報價及規則顯示追蹤基準、價差與一次性目標；向上傳遞編輯、啟停及刪除操作。 -->
<script setup lang="ts">
import { mdiPencilOutline, mdiPlus, mdiTrashCanOutline } from '@mdi/js'
import { formatPrice, priceTypeLabel } from '../../shared/format'
import type { AlertRule, PriceType, ProductCode } from '../../shared/types'

const props = defineProps<{
  product: ProductCode
  priceType: PriceType
  quoteCents: number | null
  tracking?: AlertRule
  alarms: AlertRule[]
  busy: boolean
  unavailable: boolean
}>()
const emit = defineEmits<{
  track: []
  add: []
  edit: [rule: AlertRule]
  toggle: [rule: AlertRule]
  rearm: [rule: AlertRule]
  remove: [rule: AlertRule]
}>()
const buy = computed(() => props.priceType === 'buy')
const direction = computed(() => (buy.value ? '低价买入' : '高价赎回'))
const baseLabel = computed(() => (buy.value ? '追踪底价' : '追踪高价'))
const reference = computed(() => props.tracking?.referenceCents ?? null)

// 基準位於中點。最小範圍為基準的 2%，較遠報價擴充範圍，文字始終顯示實際價差。
const meter = computed(() => {
  if (props.quoteCents === null || reference.value === null) return null
  const delta = props.quoteCents - reference.value
  const radius = Math.max(1, Math.round(reference.value * 0.02), Math.abs(delta))
  return {
    delta,
    position: `${50 + (44 * delta) / radius}%`,
  }
})
</script>

<template>
  <section class="panel alert-direction">
    <header class="alert-direction-header">
      <h2>{{ direction }}</h2>
      <div class="alert-reading">
        <span class="muted small">{{ priceTypeLabel(priceType, product) }}</span>
        <span class="number alert-current-price">{{ formatPrice(quoteCents) }}</span>
        <span v-if="quoteCents !== null" class="muted small">元/克</span>
      </div>
    </header>

    <div class="alert-tracking-row">
      <div class="alert-reference">
        <strong>{{ baseLabel }}</strong>
        <span v-if="tracking" class="number">{{ formatPrice(reference) }}</span>
        <button
          v-if="tracking"
          type="button"
          class="manage-text-button"
          :disabled="busy || unavailable"
          @click="emit('track')"
        >
          重设
        </button>
      </div>
      <button
        v-if="tracking"
        type="button"
        role="switch"
        class="manage-switch"
        :aria-label="`${direction}连续追踪`"
        :aria-checked="tracking.enabled"
        :disabled="busy || unavailable"
        @click="emit('toggle', tracking)"
      >
        <span />
      </button>
      <button
        v-else
        type="button"
        class="manage-text-button"
        :disabled="unavailable"
        @click="emit('track')"
      >
        设置基准
      </button>
    </div>

    <div v-if="meter" class="alert-meter" :style="{ '--quote-position': meter.position }">
      <div class="alert-meter-track" aria-hidden="true">
        <span v-if="meter.delta !== 0" class="alert-meter-span" />
        <span class="alert-meter-base" :class="{ 'alert-meter-together': meter.delta === 0 }" />
        <span v-if="meter.delta !== 0" class="alert-meter-quote" />
      </div>
      <div class="alert-meter-caption small">
        <span>
          {{
            meter.delta === 0
              ? '报价与基准相同'
              : `报价比基准${meter.delta < 0 ? '低' : '高'} ${formatPrice(Math.abs(meter.delta))} 元/克`
          }}
        </span>
        <span class="alert-meter-key muted" aria-hidden="true">
          <i />
          基准
          <b />
          报价
        </span>
      </div>
    </div>

    <div class="alert-alarm-heading">
      <h3>一次性提醒</h3>
      <button type="button" class="manage-text-button" :disabled="unavailable" @click="emit('add')">
        <AppIcon :path="mdiPlus" :size="17" />
        新增提醒
      </button>
    </div>
    <ul v-if="alarms.length" class="alert-alarm-list">
      <li v-for="alarm in alarms" :key="alarm.id" class="alert-alarm-item">
        <div class="alert-alarm-price">
          <span class="number">{{ buy ? '≤' : '≥' }} {{ formatPrice(alarm.thresholdCents) }}</span>
          <span class="small muted">
            {{ alarm.completedAt ? '已达标' : alarm.enabled ? '等待达标' : '已暂停' }}
          </span>
        </div>
        <div class="manage-actions">
          <button
            v-if="alarm.completedAt"
            type="button"
            class="manage-text-button"
            :disabled="busy || unavailable"
            @click="emit('rearm', alarm)"
          >
            再次启用
          </button>
          <button
            v-else
            type="button"
            role="switch"
            class="manage-switch"
            :aria-checked="alarm.enabled"
            :aria-label="`${direction} ${formatPrice(alarm.thresholdCents)} 一次性提醒`"
            :disabled="busy || unavailable"
            @click="emit('toggle', alarm)"
          >
            <span />
          </button>
          <button
            type="button"
            class="manage-icon-button"
            aria-label="编辑目标价"
            :disabled="busy || unavailable"
            @click="emit('edit', alarm)"
          >
            <AppIcon :path="mdiPencilOutline" :size="17" />
          </button>
          <button
            type="button"
            class="manage-icon-button"
            aria-label="删除一次性提醒"
            :disabled="busy || unavailable"
            @click="emit('remove', alarm)"
          >
            <AppIcon :path="mdiTrashCanOutline" :size="17" />
          </button>
        </div>
      </li>
    </ul>
  </section>
</template>
