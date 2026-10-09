/** 文件功能：逻辑删除提醒并取消尚未发送的任务，保留触发历史。 */
import { api, readId } from '../../utils/api'
import { getApplication } from '../../services/application'
export default api((event) => {
  const app = getApplication()
  app.store.deleteRule(readId(event), app.timestamp())
  return { message: '提醒已删除，历史记录已保留。' }
})
