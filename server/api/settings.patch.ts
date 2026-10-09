/** 文件功能：保存校验后的设置并即时应用，旧的未配置邮件事件不自动补寄。 */
import { api, validatedBody } from '../utils/api'
import { getApplication } from '../services/application'
import { settingsSchema } from '../../shared/schemas'
export default api(async (event) => {
  const input = await validatedBody(event, settingsSchema)
  const app = getApplication()
  const settings = app.store.updateSettings(input, app.timestamp())
  void app.dispatchMail().catch(() => console.error('邮件队列处理失败。'))
  return settings
})
