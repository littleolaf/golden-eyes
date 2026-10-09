<!-- 文件功能：四页共用导航、明暗切换和中文反馈；桌面顶栏、手机底栏，不含账号或登录入口。 -->
<script setup lang="ts">
import {
  mdiChartLine,
  mdiBellOutline,
  mdiHistory,
  mdiCogOutline,
  mdiWeatherNight,
  mdiWhiteBalanceSunny,
  mdiClose,
} from '@mdi/js'
const links = [
  { to: '/', label: '金价监控', icon: mdiChartLine },
  { to: '/alerts', label: '价格提醒', icon: mdiBellOutline },
  { to: '/history', label: '历史记录', icon: mdiHistory },
  { to: '/settings', label: '系统设置', icon: mdiCogOutline },
]
const route = useRoute()
const activeLink = computed(() =>
  Math.max(
    0,
    links.findIndex((link) => route.path === link.to),
  ),
)
const { isDark, toggleTheme } = useThemePreference()
const { toast } = useFeedback()
</script>
<template>
  <div class="app-shell">
    <a class="skip-link" href="#main-content">跳转到主要内容</a>
    <header class="site-header">
      <GlassSurface
        class="header-glass"
        :corner-radius="999"
        :displacement-scale="48"
        :blur="22"
        :elasticity="0.12"
      >
        <div class="header-inner">
          <NuxtLink to="/" class="brand" aria-label="黄金眼首页">
            <svg viewBox="0 0 40 40" aria-hidden="true">
              <path
                d="M3 20Q20 1 37 20Q20 39 3 20Z"
                fill="none"
                stroke="currentColor"
                stroke-width="1.8"
              />
              <circle cx="20" cy="20" r="6" fill="currentColor" />
            </svg>
            <span>黄金眼</span>
          </NuxtLink>
          <nav class="desktop-nav" aria-label="主要导航" :style="{ '--nav-active': activeLink }">
            <span class="desktop-nav-indicator" aria-hidden="true" />
            <NuxtLink
              v-for="link in links"
              :key="link.to"
              :to="link.to"
              :class="{ active: route.path === link.to }"
              :aria-current="route.path === link.to ? 'page' : undefined"
            >
              {{ link.label }}
            </NuxtLink>
          </nav>
          <v-btn
            variant="text"
            class="theme-button"
            :aria-label="isDark ? '切换为明亮主题' : '切换为深色主题'"
            :title="isDark ? '切换为明亮主题' : '切换为深色主题'"
            @click="toggleTheme"
          >
            <AppIcon :path="isDark ? mdiWhiteBalanceSunny : mdiWeatherNight" />
          </v-btn>
        </div>
      </GlassSurface>
    </header>
    <main id="main-content" class="page-container" tabindex="-1"><slot /></main>
    <footer class="site-footer">
      <span>积存金与如意金积存 · 工商银行</span>
      <span>价格单位：元/克 · 时间：北京时间</span>
    </footer>
    <nav class="mobile-nav" aria-label="主要导航">
      <GlassSurface
        class="navigation-glass"
        :corner-radius="28"
        :displacement-scale="36"
        :blur="22"
        :elasticity="0"
      >
        <div class="mobile-nav-inner">
          <NuxtLink
            v-for="link in links"
            :key="link.to"
            :to="link.to"
            :class="{ active: route.path === link.to }"
            :aria-current="route.path === link.to ? 'page' : undefined"
          >
            <AppIcon :path="link.icon" />
            <span>{{ link.label }}</span>
          </NuxtLink>
        </div>
      </GlassSurface>
    </nav>
    <v-snackbar
      v-model="toast.visible"
      :timeout="6000"
      :color="toast.error ? 'error' : undefined"
      location="bottom"
      role="status"
      class="feedback-toast"
    >
      {{ toast.message }}
      <template #actions>
        <v-btn variant="text" aria-label="关闭提示" @click="toast.visible = false">
          <AppIcon :path="mdiClose" />
        </v-btn>
      </template>
    </v-snackbar>
  </div>
</template>
