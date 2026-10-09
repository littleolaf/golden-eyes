<!-- 文件功能：渲染应用内提供的 SVG 路径，图标本身为装饰，按钮或导航提供中文标签。 -->
<script setup lang="ts">
defineProps<{ path: string; size?: number }>()
</script>
<template>
  <svg
    :width="size ?? 22"
    :height="size ?? 22"
    viewBox="0 0 24 24"
    fill="currentColor"
    aria-hidden="true"
    focusable="false"
  >
    <path :d="path" />
  </svg>
</template>
