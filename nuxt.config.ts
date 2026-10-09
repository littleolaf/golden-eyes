/** 文件功能：在官方 Nuxt 工程中配置中文界面、自托管资源和服务端依赖；采集开关见 .env.example。 */
export default defineNuxtConfig({
  compatibilityDate: '2026-10-08',
  devtools: { enabled: false },
  modules: ['vuetify-nuxt-module', '@nuxt/eslint'],
  css: [
    '@fontsource/noto-sans-sc/400.css',
    '@fontsource/noto-sans-sc/600.css',
    '@fontsource-variable/space-grotesk',
    '~/assets/css/main.css',
  ],
  app: {
    head: {
      title: '黄金眼',
      htmlAttrs: { lang: 'zh-CN', 'data-theme': 'light' },
      meta: [
        { name: 'description', content: '工行积存金与如意金积存价格监控、历史记录与邮件提醒。' },
      ],
      link: [{ rel: 'icon', type: 'image/svg+xml', href: '/favicon.svg' }],
      // 在浏览器开始绘制前恢复主题，避免深色主题出现明亮首屏。
      script: [
        {
          innerHTML:
            "try{var t=localStorage.getItem('golden-eyes-theme');document.documentElement.dataset.theme=t==='dark'?'dark':'light'}catch(e){}",
          tagPosition: 'head',
        },
      ],
    },
  },
  vuetify: {
    moduleOptions: { importComposables: false },
    vuetifyOptions: {
      icons: { defaultSet: 'mdi-svg' },
      locale: { locale: 'zhHans', fallback: 'zhHans' },
      localeMessages: ['zhHans'],
      date: { locale: { zhHans: 'zh-CN' } },
      theme: {
        defaultTheme: 'light',
        themes: {
          light: {
            dark: false,
            colors: {
              background: '#F5F7FA',
              surface: '#FFFFFF',
              primary: '#8C6B2F',
              'on-primary': '#FFFFFF',
              'on-surface': '#19212D',
              error: '#A43535',
              success: '#276A50',
            },
          },
          dark: {
            dark: true,
            colors: {
              background: '#15191F',
              surface: '#20262E',
              primary: '#D8C295',
              'on-primary': '#19212D',
              'on-surface': '#F2F4F7',
              error: '#F2A4A4',
              success: '#8BD1B0',
            },
          },
        },
      },
      defaults: {
        VTextField: {
          variant: 'outlined',
          color: 'primary',
          density: 'comfortable',
          rounded: 'lg',
        },
        VSelect: { variant: 'outlined', color: 'primary', density: 'comfortable', rounded: 'lg' },
        VBtn: { rounded: 'pill', minHeight: 44, style: 'text-transform:none;letter-spacing:0' },
      },
    },
  },
  nitro: { preset: 'node-server', externals: { external: ['better-sqlite3'] } },
  typescript: { strict: true },
})
