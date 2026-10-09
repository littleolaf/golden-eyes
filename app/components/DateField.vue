<!-- 文件功能：提供中文日期选择，避免原生日期控件随浏览器语言显示英文；输入输出为日历日期字符串。 -->
<script setup lang="ts">
const model = defineModel<string>({ default: '' })
defineProps<{ label: string; min?: string; max?: string; disabled?: boolean }>()
const open = ref(false)
const display = computed(() =>
  model.value ? model.value.replace('-', '年').replace('-', '月') + '日' : '',
)
const selected = computed({
  get: () => {
    if (!model.value) return null
    const [year, month, day] = model.value.split('-').map(Number)
    return new Date(year!, month! - 1, day!)
  },
  set: (value: unknown) => {
    if (!(value instanceof Date)) return
    model.value = `${value.getFullYear()}-${String(value.getMonth() + 1).padStart(2, '0')}-${String(value.getDate()).padStart(2, '0')}`
    open.value = false
  },
})
</script>
<template>
  <v-menu v-model="open" :close-on-content-click="false" :disabled="disabled" location="bottom">
    <template #activator="{ props }">
      <v-text-field
        v-bind="props"
        :model-value="display"
        :label="label"
        :disabled="disabled"
        readonly
        hide-details
        aria-haspopup="dialog"
        @keydown.enter.prevent="!disabled && (open = true)"
        @keydown.space.prevent="!disabled && (open = true)"
      />
    </template>
    <v-date-picker
      v-model="selected"
      :min="min"
      :max="max"
      :disabled="disabled"
      title="选择日期"
      header="日期"
      color="primary"
      locale="zh-CN"
      hide-actions
    />
  </v-menu>
</template>
