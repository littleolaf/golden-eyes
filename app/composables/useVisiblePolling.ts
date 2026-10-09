/** 文件功能：页面可见时每三十秒读取后台状态；隐藏或离开页面时停止，不直接请求银行。 */
export function useVisiblePolling(refresh: () => Promise<unknown>) {
  let timer: ReturnType<typeof setInterval> | undefined
  let busy = false
  const poll = async () => {
    if (busy || document.hidden) return
    busy = true
    try {
      await refresh()
    } finally {
      busy = false
    }
  }
  const sync = () => {
    if (timer) clearInterval(timer)
    timer = undefined
    if (!document.hidden) {
      timer = setInterval(() => {
        void poll().catch(() => {})
      }, 30000)
      void poll().catch(() => {})
    }
  }
  onMounted(() => {
    document.addEventListener('visibilitychange', sync)
    sync()
  })
  onBeforeUnmount(() => {
    if (timer) clearInterval(timer)
    document.removeEventListener('visibilitychange', sync)
  })
}
