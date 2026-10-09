/** 文件功能：使用已保存的邮件配置发送中文测试邮件，响应仅确认服务器接受。 */
import { api } from '../../utils/api'
import { getApplication } from '../../services/application'
export default api(async () => {
  await getApplication().sendTestEmail()
  return { message: '测试邮件已交给邮件服务器，请检查收件箱和垃圾邮件。' }
})
