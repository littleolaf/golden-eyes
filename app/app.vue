<!-- 文件功能：官方 Nuxt 应用入口，显示共用布局和页面，并提供简体中文路由播报。 -->
<template>
  <v-app>
    <NuxtRouteAnnouncer />
    <NuxtLayout><NuxtPage /></NuxtLayout>
  </v-app>
</template>
