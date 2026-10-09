<!-- 文件功能：共用页面标题、说明和主要操作，手机下自然换行。 -->
<script setup lang="ts">
defineProps<{ title: string; description: string }>()
</script>
<template>
  <header class="page-heading">
    <div>
      <h1>{{ title }}</h1>
      <p>{{ description }}</p>
    </div>
    <div class="heading-actions"><slot /></div>
  </header>
</template>
