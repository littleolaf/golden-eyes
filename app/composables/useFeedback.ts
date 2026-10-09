/** 文件功能：显示中文操作结果；上游错误只采用服务端返回的安全中文，否则显示统一提示。 */
export function errorMessage(error: unknown): string {
  const value = error as {
    data?: { data?: { message?: string }; message?: string }
    message?: string
  }
  const message = value?.data?.data?.message ?? value?.data?.message
  return message && /[\u4e00-\u9fff]/.test(message) ? message : '操作未完成，请检查网络后重试。'
}
export function useFeedback() {
  const toast = useState('feedback', () => ({ visible: false, message: '', error: false }))
  const notify = (message: string, error = false) => {
    toast.value = { visible: true, message, error }
  }
  return { toast, notify }
}
