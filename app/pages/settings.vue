<!-- 文件功能：保存采集与邮件设置，展示独立的数据管理；密码不回填，失败保留表单，清理与设置保存分开。 -->
<script setup lang="ts">
import { mdiContentSaveOutline, mdiEmailOutline } from '@mdi/js'
import type { AppSettings, Overview, SettingsInput } from '../../shared/types'
import { settingsSchema } from '../../shared/schemas'
useHead({ title: '系统设置 · 黄金眼' })
const settings = await useFetch<AppSettings>('/api/settings')
const overview = await useFetch<Overview>('/api/overview')
const { notify } = useFeedback()
const form = reactive({
  monitoringEnabled: true,
  collectionIntervalMinutes: '1',
  smtpHost: '',
  smtpPort: '465',
  smtpSecurity: 'tls' as 'tls' | 'starttls',
  smtpUser: '',
  smtpPassword: '',
  clearSmtpPassword: false,
  fromAddress: '',
  recipientAddress: '',
})
const savedForm = ref('')
const initialized = ref(false)
const saving = ref(false)
const testing = ref(false)
const formError = ref('')
const fieldErrors = ref<Record<string, string>>({})
const encryptedItems = [
  { title: '直接加密连接', value: 'tls' },
  { title: '连接后升级加密', value: 'starttls' },
]
function loadForm(value: AppSettings) {
  Object.assign(form, {
    monitoringEnabled: value.monitoringEnabled,
    collectionIntervalMinutes: String(value.collectionIntervalMinutes),
    smtpHost: value.smtpHost,
    smtpPort: String(value.smtpPort),
    smtpSecurity: value.smtpSecurity,
    smtpUser: value.smtpUser,
    smtpPassword: '',
    clearSmtpPassword: false,
    fromAddress: value.fromAddress,
    recipientAddress: value.recipientAddress,
  })
  initialized.value = true
  savedForm.value = JSON.stringify(form)
}
watch(
  settings.data,
  (value) => {
    if (value && !initialized.value) loadForm(value)
  },
  { immediate: true },
)
const dirty = computed(() => savedForm.value !== JSON.stringify(form))
useVisiblePolling(() => overview.refresh())
/** 调整加密方式时只建议常用端口，用户自行填写的其他端口保持原样。 */
watch(
  () => form.smtpSecurity,
  (value) => {
    if (form.smtpPort === '465' || form.smtpPort === '587')
      form.smtpPort = value === 'tls' ? '465' : '587'
  },
)
async function saveSettings() {
  formError.value = ''
  fieldErrors.value = {}
  const input: SettingsInput = {
    ...form,
    collectionIntervalMinutes: Number(form.collectionIntervalMinutes),
    smtpPort: Number(form.smtpPort),
  }
  const checked = settingsSchema.safeParse(input)
  if (!checked.success) {
    for (const issue of checked.error.issues)
      fieldErrors.value[String(issue.path[0])] = /[\u4e00-\u9fff]/.test(issue.message)
        ? issue.message
        : '请填写有效内容。'
    formError.value = '请检查标出的内容。'
    return
  }
  saving.value = true
  try {
    const value = await $fetch<AppSettings>('/api/settings', {
      method: 'PATCH',
      body: checked.data,
    })
    settings.data.value = value
    loadForm(value)
    await overview.refresh()
    notify('设置已保存并生效。')
  } catch (error) {
    formError.value = errorMessage(error)
  } finally {
    saving.value = false
  }
}
async function sendTestEmail() {
  testing.value = true
  try {
    const result = await $fetch<{ message: string }>('/api/mail/test', { method: 'POST', body: {} })
    notify(result.message)
  } catch (error) {
    notify(errorMessage(error), true)
  } finally {
    testing.value = false
  }
}
</script>
<template>
  <div class="page-stack">
    <PageHeading title="系统设置" description="调整查价节奏，管理邮件通知和历史数据。" />
    <v-alert v-if="settings.error.value" type="error" variant="tonal">
      设置暂时无法读取，请重试后再保存。
      <v-btn variant="text" @click="settings.refresh()">重新读取</v-btn>
    </v-alert>
    <p v-if="!initialized" class="muted" role="status">正在读取设置…</p>
    <form v-else class="page-stack" @submit.prevent="saveSettings">
      <section class="panel form-section">
        <div class="section-heading">
          <div>
            <h2>自动查价</h2>
            <p>积存金保存每次采集；如意金积存只保存买入价或赎回价变化的报价。</p>
          </div>
        </div>
        <div class="form-grid">
          <v-text-field
            v-model="form.collectionIntervalMinutes"
            label="查价间隔"
            suffix="分钟"
            inputmode="numeric"
            :error-messages="fieldErrors.collectionIntervalMinutes"
            hint="默认一分钟，适用于两种产品。"
            persistent-hint
          />
          <v-switch
            v-model="form.monitoringEnabled"
            label="启用自动监控"
            color="primary"
            :error-messages="fieldErrors.monitoringEnabled"
          />
        </div>
        <v-alert
          v-if="overview.data.value && !overview.data.value.monitor.automaticCollectionAvailable"
          type="info"
          variant="tonal"
          class="mt-4"
        >
          后台采集已在启动配置中关闭。开启启动配置并重启服务后，监控开关才会生效；立即查价仍可使用。
        </v-alert>
        <p class="small muted mt-4">
          修改频率或重新启用后重新计算下次查价时间，服务重启会恢复已保存的调度状态。
        </p>
      </section>
      <section class="panel form-section">
        <div class="section-heading">
          <div>
            <h2>邮件服务器</h2>
            <p>连接资料保存后立即生效，测试邮件使用已保存的配置。</p>
          </div>
        </div>
        <div class="form-grid">
          <v-text-field
            v-model="form.smtpHost"
            label="邮件服务器地址"
            placeholder="填写服务器域名或地址"
            autocomplete="off"
            :error-messages="fieldErrors.smtpHost"
          />
          <v-text-field
            v-model="form.smtpPort"
            label="端口"
            inputmode="numeric"
            :error-messages="fieldErrors.smtpPort"
          />
          <v-select
            v-model="form.smtpSecurity"
            label="加密方式"
            :items="encryptedItems"
            :error-messages="fieldErrors.smtpSecurity"
          />
          <v-text-field
            v-model="form.smtpUser"
            label="邮件账号"
            autocomplete="off"
            :error-messages="fieldErrors.smtpUser"
          />
          <v-text-field
            v-model="form.smtpPassword"
            type="password"
            label="邮件密码或授权码"
            autocomplete="new-password"
            :disabled="form.clearSmtpPassword"
            :error-messages="fieldErrors.smtpPassword"
            :hint="
              settings.data.value?.smtpPasswordConfigured
                ? '已保存密码。留空保存会保留原密码。'
                : '尚未保存密码。请填写邮件密码或授权码。'
            "
            persistent-hint
          />
          <v-checkbox
            v-model="form.clearSmtpPassword"
            label="清除已保存的密码"
            color="primary"
            :disabled="!settings.data.value?.smtpPasswordConfigured"
            @update:model-value="
              (value) => {
                if (value) form.smtpPassword = ''
              }
            "
          />
          <v-text-field
            v-model="form.fromAddress"
            label="寄件邮箱"
            type="email"
            autocomplete="email"
            :error-messages="fieldErrors.fromAddress"
          />
          <v-text-field
            v-model="form.recipientAddress"
            label="收件邮箱"
            type="email"
            autocomplete="email"
            :error-messages="fieldErrors.recipientAddress"
          />
        </div>
        <p class="small muted mt-2">
          未配置邮件时保留提醒记录，之后不会自动补寄旧记录。若邮件发送结果待确认，请检查收件箱后再手动补寄。
        </p>
        <div class="inline-actions mt-6">
          <v-btn
            variant="outlined"
            :loading="testing"
            :disabled="
              dirty || saving || !form.smtpHost || !form.fromAddress || !form.recipientAddress
            "
            @click="sendTestEmail"
          >
            <AppIcon :path="mdiEmailOutline" class="mr-2" />
            发送测试邮件
          </v-btn>
          <span v-if="dirty" class="small muted">请先保存修改，再测试邮件。</span>
        </div>
      </section>
      <v-alert v-if="formError" type="error" variant="tonal" role="alert">{{ formError }}</v-alert>
      <div class="form-footer">
        <span v-if="dirty" class="muted small">有尚未保存的修改</span>
        <v-btn type="submit" color="primary" :loading="saving" :disabled="testing || !dirty">
          <AppIcon :path="mdiContentSaveOutline" class="mr-2" />
          保存设置
        </v-btn>
      </div>
    </form>
    <StorageManager />
  </div>
</template>
