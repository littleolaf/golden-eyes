<!-- 檔案功能：依序呈現採集、SMTP 與資料管理。郵件支援多個收件地址，採集和郵件各自保存，資料清理由 StorageManager 預覽確認。 -->
<script setup lang="ts">
import { mdiClose } from '@mdi/js'
import { formatTime, productName } from '../../shared/format'
import { settingsSchema, splitRecipientAddresses } from '../../shared/schemas'
import type { AppSettings, MonitorState, Overview } from '../../shared/types'

useHead({ title: '系统设置 · 黄金眼' })
const [settings, overview] = await Promise.all([
  useFetch<AppSettings>('/api/settings', { key: 'management-settings' }),
  useFetch<Overview>('/api/overview', { key: 'management-overview' }),
])
const { notify } = useFeedback()
const monitoring = reactive({ enabled: true, interval: '' })
const mail = reactive({
  smtpHost: '',
  smtpPort: '465',
  smtpSecurity: 'tls' as 'tls' | 'starttls',
  smtpUser: '',
  smtpPassword: '',
  clearSmtpPassword: false,
  fromAddress: '',
  recipientAddress: '',
})
const mailOpen = ref(false)
const savingMonitor = ref(false)
const savingMail = ref(false)
const testing = ref(false)
const monitorError = ref('')
const mailError = ref('')
const testError = ref('')
const testFields = computed(() => settings.data.value?.mailStatus)
const savedRecipients = computed(() =>
  splitRecipientAddresses(settings.data.value?.recipientAddress ?? ''),
)
const mailHeading = computed(() => {
  const status = testFields.value
  if (!status) return '正在读取配置'
  if (!status.configured) return '未配置'
  if (!status.lastTest) return '待测试'
  return {
    accepted: '邮件服务器已接收',
    failed: '测试失败',
    uncertain: '测试结果待确认',
  }[status.lastTest.outcome]
})
const monitorDirty = computed(() => {
  const saved = settings.data.value
  return (
    !!saved &&
    (monitoring.enabled !== saved.monitoringEnabled ||
      monitoring.interval !== String(saved.collectionIntervalMinutes))
  )
})
const serviceAvailable = computed(() => overview.data.value?.monitor.automaticCollectionAvailable)
const encryption = [
  { title: '直接加密连接', value: 'tls' },
  { title: '连接后升级加密', value: 'starttls' },
]
let mailTrigger: HTMLElement | null = null
let monitorInitialized = false

/** 只在第一次讀到設定時填入採集草稿，郵件與狀態輪詢不覆蓋輸入。 */
watch(
  settings.data,
  (value) => {
    if (value && !monitorInitialized) {
      monitorInitialized = true
      monitoring.enabled = value.monitoringEnabled
      monitoring.interval = String(value.collectionIntervalMinutes)
    }
  },
  { immediate: true },
)
useVisiblePolling(() => overview.refresh())

/** 用短標籤表示個別產品狀態；錯誤詳細內容顯示在該產品的時間下方。 */
function monitorLabel(state: MonitorState) {
  if (!state.automaticCollectionAvailable) return '未启用'
  if (state.isCollecting) return '查价中'
  if (!state.active) return '已暂停'
  return state.lastError ? '上次失败' : '运行中'
}

/** 部分更新採集欄位，回應不會覆蓋尚未提交的郵件編輯。 */
async function saveMonitor() {
  monitorError.value = ''
  const checked = settingsSchema.safeParse({
    monitoringEnabled: monitoring.enabled,
    collectionIntervalMinutes: Number(monitoring.interval),
  })
  if (!checked.success) {
    monitorError.value = checked.error.issues[0]?.message ?? '请输入有效的查价间隔。'
    return
  }
  savingMonitor.value = true
  try {
    const result = await $fetch<AppSettings>('/api/settings', {
      method: 'PATCH',
      body: checked.data,
    })
    settings.data.value = result
    monitoring.interval = String(result.collectionIntervalMinutes)
    await overview.refresh()
    notify('查价设置已保存。')
  } catch (error) {
    monitorError.value = errorMessage(error)
  } finally {
    savingMonitor.value = false
  }
}

/** 從已儲存的郵件欄位開始編輯，不讀取密碼。 */
function editMail() {
  const saved = settings.data.value
  if (!saved) return
  mailTrigger = document.activeElement instanceof HTMLElement ? document.activeElement : null
  Object.assign(mail, {
    smtpHost: saved.smtpHost,
    smtpPort: String(saved.smtpPort),
    smtpSecurity: saved.smtpSecurity,
    smtpUser: saved.smtpUser,
    smtpPassword: '',
    clearSmtpPassword: false,
    fromAddress: saved.fromAddress,
    recipientAddress: savedRecipients.value.join('\n'),
  })
  mailError.value = ''
  mailOpen.value = true
}

/** 只有使用者切換加密方式時，才依原本的預設埠切換草稿值。 */
function changeEncryption(value: 'tls' | 'starttls') {
  mail.smtpSecurity = value
  if (mail.smtpPort === '465' || mail.smtpPort === '587')
    mail.smtpPort = value === 'tls' ? '465' : '587'
}

function restoreMailFocus() {
  mailTrigger?.focus()
  mailTrigger = null
}

/** 校驗並獨立更新 SMTP 欄位；提交成功後清除本地密碼草稿。 */
async function saveMail() {
  mailError.value = ''
  const checked = settingsSchema.safeParse({ ...mail, smtpPort: Number(mail.smtpPort) })
  if (!checked.success) {
    mailError.value = checked.error.issues[0]?.message ?? '请检查邮件配置。'
    return
  }
  savingMail.value = true
  try {
    settings.data.value = await $fetch<AppSettings>('/api/settings', {
      method: 'PATCH',
      body: checked.data,
    })
    mail.smtpPassword = ''
    testError.value = ''
    mailOpen.value = false
    notify('邮件配置已保存。')
  } catch (error) {
    mailError.value = errorMessage(error)
  } finally {
    savingMail.value = false
  }
}

/** 測試端點只使用已儲存的配置，完成後同步該版本的測試結果。 */
async function sendTestMail() {
  testError.value = ''
  testing.value = true
  try {
    const result = await $fetch<{ message: string }>('/api/mail/test', { method: 'POST', body: {} })
    notify(result.message)
  } catch (error) {
    testError.value = errorMessage(error)
  } finally {
    try {
      await settings.refresh()
    } finally {
      testing.value = false
    }
  }
}
</script>

<template>
  <div class="page-stack">
    <PageHeading title="系统设置" />

    <v-alert v-if="settings.error.value" type="error" variant="tonal">
      无法读取设置。
      <button type="button" class="manage-text-button" @click="settings.refresh()">重新读取</button>
    </v-alert>

    <section id="collection" class="panel settings-collection">
      <h2>自动查价</h2>
      <div
        v-for="item in overview.data.value?.products ?? []"
        :key="item.product"
        class="manage-monitor-item"
      >
        <div class="manage-monitor-title">
          <strong>{{ productName(item.product) }}</strong>
          <span class="manage-state" :data-active="item.monitor.active && !item.monitor.lastError">
            {{ monitorLabel(item.monitor) }}
          </span>
        </div>
        <dl class="manage-monitor-times small">
          <div>
            <dt>最近成功</dt>
            <dd class="number">{{ formatTime(item.monitor.lastSuccessAt, true) }}</dd>
          </div>
          <div>
            <dt>下次查价</dt>
            <dd class="number">{{ formatTime(item.monitor.nextRunAt, true) }}</dd>
          </div>
        </dl>
        <p v-if="item.monitor.lastError" class="small manage-form-error manage-monitor-help">
          {{ item.monitor.lastError }}
        </p>
      </div>
      <p v-if="overview.error.value" class="small manage-form-error">
        无法读取查价状态。
        <button type="button" class="manage-text-button" @click="overview.refresh()">
          重新读取
        </button>
      </p>
      <form v-if="settings.data.value" class="manage-monitor-form" @submit.prevent="saveMonitor">
        <v-text-field
          v-model="monitoring.interval"
          label="查价间隔"
          suffix="分钟"
          inputmode="numeric"
          hide-details="auto"
        />
        <button
          role="switch"
          class="manage-switch manage-labelled-switch"
          type="button"
          :aria-checked="monitoring.enabled"
          :disabled="serviceAvailable === false || savingMonitor"
          @click="monitoring.enabled = !monitoring.enabled"
        >
          <span />
          启用自动查价
        </button>
        <p
          v-if="serviceAvailable === false || !monitoring.enabled"
          class="small muted manage-monitor-help"
        >
          {{
            serviceAvailable === false
              ? '服务端采集已关闭，手动查价仍可使用。'
              : '手动查价仍会检查提醒条件。'
          }}
        </p>
        <p v-if="monitorError" class="small manage-form-error manage-monitor-help" role="alert">
          {{ monitorError }}
        </p>
        <div class="manage-footer manage-monitor-save">
          <v-btn
            type="submit"
            color="primary"
            rounded="pill"
            :loading="savingMonitor"
            :disabled="!monitorDirty"
          >
            保存查价设置
          </v-btn>
        </div>
      </form>
    </section>

    <section id="mail" class="panel settings-mail">
      <h2>邮件通知</h2>
      <div class="manage-mail-status">
        <span class="manage-state" :data-active="testFields?.lastTest?.outcome === 'accepted'">
          {{ mailHeading }}
        </span>
        <p v-if="testFields?.lastTest" class="small muted">
          上次测试 {{ formatTime(testFields.lastTest.testedAt) }}
        </p>
        <p
          v-if="testFields?.lastTest && testFields.lastTest.outcome !== 'accepted'"
          class="small muted"
        >
          {{ testFields.lastTest.message }}
        </p>
      </div>
      <dl v-if="savedRecipients.length" class="manage-mail-recipient">
        <dt class="small muted">收件邮箱</dt>
        <dd v-for="address in savedRecipients" :key="address">{{ address }}</dd>
      </dl>
      <p
        v-if="testError && testError !== testFields?.lastTest?.message"
        class="small manage-form-error"
        role="alert"
      >
        {{ testError }}
      </p>
      <div class="manage-footer">
        <button
          class="manage-button"
          type="button"
          :disabled="!settings.data.value || savingMail"
          @click="editMail"
        >
          {{ testFields?.configured ? '编辑配置' : '配置邮件' }}
        </button>
        <v-btn
          variant="outlined"
          rounded="pill"
          :disabled="!testFields?.configured || savingMail"
          :loading="testing"
          @click="sendTestMail"
        >
          发送测试邮件
        </v-btn>
      </div>
    </section>
    <StorageManager />

    <v-dialog
      v-model="mailOpen"
      content-class="manage-editor-position"
      :persistent="savingMail"
      aria-labelledby="mail-editor-title"
      @after-leave="restoreMailFocus"
    >
      <v-card class="manage-editor-panel" elevation="0">
        <header class="manage-editor-heading">
          <div>
            <h2 id="mail-editor-title">编辑邮件配置</h2>
          </div>
          <button
            type="button"
            class="manage-icon-button"
            aria-label="关闭邮件配置"
            :disabled="savingMail"
            @click="mailOpen = false"
          >
            <AppIcon :path="mdiClose" :size="20" />
          </button>
        </header>
        <form class="manage-editor-form" @submit.prevent="saveMail">
          <v-textarea
            v-model="mail.recipientAddress"
            label="收件邮箱"
            hint="每行一个，也可用逗号分隔。多个地址使用密送。"
            persistent-hint
            rows="3"
            max-rows="6"
            auto-grow
            autocomplete="off"
            autofocus
          />
          <v-text-field
            v-model="mail.fromAddress"
            label="寄件邮箱"
            type="email"
            autocomplete="email"
            hide-details="auto"
          />
          <v-text-field
            v-model="mail.smtpHost"
            label="邮件服务器地址"
            autocomplete="off"
            hide-details="auto"
          />
          <div class="manage-field-grid">
            <v-select
              :model-value="mail.smtpSecurity"
              :items="encryption"
              label="加密方式"
              hide-details="auto"
              @update:model-value="changeEncryption"
            />
            <v-text-field
              v-model="mail.smtpPort"
              label="端口"
              inputmode="numeric"
              hide-details="auto"
            />
          </div>
          <v-text-field
            v-model="mail.smtpUser"
            label="邮件账号"
            autocomplete="off"
            hide-details="auto"
          />
          <v-text-field
            v-model="mail.smtpPassword"
            label="密码或授权码"
            type="password"
            autocomplete="new-password"
            :disabled="mail.clearSmtpPassword"
            :hint="
              settings.data.value?.smtpPasswordConfigured ? '留空会保留已保存的密码。' : undefined
            "
            persistent-hint
            hide-details="auto"
          />
          <v-checkbox
            v-if="settings.data.value?.smtpPasswordConfigured"
            v-model="mail.clearSmtpPassword"
            label="清除已保存的密码"
            hide-details
            @update:model-value="$event && (mail.smtpPassword = '')"
          />
          <v-alert v-if="mailError" type="error" variant="tonal" role="alert">
            {{ mailError }}
          </v-alert>
          <footer class="manage-editor-actions">
            <button
              type="button"
              class="manage-text-button"
              :disabled="savingMail"
              @click="mailOpen = false"
            >
              取消
            </button>
            <v-btn type="submit" color="primary" rounded="pill" :loading="savingMail">
              保存邮件配置
            </v-btn>
          </footer>
        </form>
      </v-card>
    </v-dialog>
  </div>
</template>
