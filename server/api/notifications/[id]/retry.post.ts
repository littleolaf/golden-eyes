/** 檔案功能：以觸發事件編號補寄同筆查價的郵件批次；已接受或正在寄送的批次禁止重入隊列。 */
import { api, readId } from '../../../utils/api'
import { getApplication } from '../../../services/application'
export default api((event) => {
  const app = getApplication()
  const id = readId(event)
  app.store.retryMail(id)
  void app.dispatchMail().catch(() => console.error('邮件队列处理失败。'))
  return { message: '已将这封邮件加入补寄队列。' }
})
