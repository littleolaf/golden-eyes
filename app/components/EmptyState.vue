<!-- 文件功能：展示空数据的下一步操作，不使用虚构报价或装饰性数字。 -->
<script setup lang="ts">
defineProps<{ title: string; description: string }>()
</script>
<template>
  <div class="empty-state">
    <p class="empty-title">{{ title }}</p>
    <p>{{ description }}</p>
    <slot />
  </div>
</template>
