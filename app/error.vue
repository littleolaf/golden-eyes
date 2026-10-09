<!-- 文件功能：使用简体中文显示错误页，不直接展示上游英文或内部异常；提供返回首页操作。 -->
<script setup lang="ts">
import type { NuxtError } from '#app'
const props = defineProps<{ error: NuxtError }>()
useHead({ title: '页面暂时无法显示 · 黄金眼', htmlAttrs: { lang: 'zh-CN' } })
</script>
<template>
  <div class="error-page">
    <img src="/favicon.svg" width="48" height="48" alt="黄金眼" />
    <h1>{{ props.error.statusCode === 404 ? '页面不存在' : '页面暂时无法显示' }}</h1>
    <p>
      {{
        props.error.statusCode === 404
          ? '请检查页面地址，或返回金价监控。'
          : '请稍后重试，或返回金价监控。'
      }}
    </p>
    <button type="button" @click="clearError({ redirect: '/' })">返回金价监控</button>
  </div>
</template>
<style scoped>
.error-page {
  min-height: 100vh;
  display: flex;
  flex-direction: column;
  gap: 24px;
  align-items: center;
  justify-content: center;
  padding: 32px;
  text-align: center;
}
.error-page p {
  color: var(--muted);
}
button {
  background: var(--gold);
  color: var(--on-gold);
  border: 0;
  border-radius: 28px;
  padding: 14px 24px;
  font: inherit;
}
</style>
