/** 文件功能：扩展 Nuxt 生成的代码检查配置；需先执行静态类型准备命令 nuxt prepare。 */
import withNuxt from './.nuxt/eslint.config.mjs'

export default withNuxt({
  ignores: ['data/**', '.npm-cache/**', 'coverage/**'],
  rules: {
    'vue/multi-word-component-names': 'off',
    // 与 Prettier 的 Vue 模板格式一致，避免格式化和检查反复修改空标签。
    'vue/html-self-closing': [
      'error',
      { html: { void: 'always', normal: 'any', component: 'always' } },
    ],
  },
})
