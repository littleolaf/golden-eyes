/** 文件功能：明暗主题一键切换并保存选择，同步 CSS 与 Vuetify；首次使用明亮主题。 */
import { useTheme } from 'vuetify'
export type ThemePreference = 'light' | 'dark'
export function useThemePreference() {
  const preference = useState<ThemePreference>('theme-preference', () => 'light')
  if (import.meta.client) {
    const saved = document.documentElement.dataset.theme
    if (saved === 'light' || saved === 'dark') preference.value = saved
  }
  // 让页面标题变更后的头部同步仍保留手动主题，避免路由切换重置根节点属性。
  useHead(() => ({ htmlAttrs: { 'data-theme': preference.value } }))
  const isDark = useState('theme-dark', () => false)
  const theme = useTheme()
  const apply = () => {
    isDark.value = preference.value === 'dark'
    theme.change(isDark.value ? 'dark' : 'light')
    document.documentElement.dataset.theme = preference.value
  }
  const setPreference = (value: ThemePreference) => {
    preference.value = value
    apply()
    try {
      localStorage.setItem('golden-eyes-theme', value)
    } catch {
      /* 浏览器禁用存储时保留当前选择。 */
    }
  }
  onMounted(() => {
    const saved = document.documentElement.dataset.theme
    if (saved === 'light' || saved === 'dark') preference.value = saved
    apply()
  })
  const toggleTheme = () => setPreference(preference.value === 'dark' ? 'light' : 'dark')
  return { preference, isDark, toggleTheme }
}
