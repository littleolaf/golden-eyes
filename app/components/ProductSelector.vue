<!-- 文件功能：两种工行黄金产品的中文切换按钮；键盘可操作，明确标记当前选择。 -->
<script setup lang="ts">
import { PRODUCTS, type ProductCode } from '../../shared/types'
const model = defineModel<ProductCode>({ required: true })
</script>
<template>
  <div class="product-selector" role="group" aria-label="选择黄金产品">
    <button
      v-for="item in PRODUCTS"
      :key="item.code"
      type="button"
      :class="{ selected: model === item.code }"
      :aria-pressed="model === item.code"
      @click="model = item.code"
    >
      {{ item.name }}
    </button>
  </div>
</template>
