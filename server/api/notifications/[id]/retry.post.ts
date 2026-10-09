/** 文件功能：补寄失败、未配置或待确认事件；不允许已发送事件重复入队。 */
import { api, readId } from '../../../utils/api'
import { getApplication } from '../../../services/application'
export default api((event) => {
  const app = getApplication()
  const id = readId(event)
  app.store.retryMail(id)
  void app.dispatchMail().catch(() => console.error('邮件队列处理失败。'))
  return { message: '已加入补寄队列。' }
})
