/** 檔案功能：依已儲存配置寄送測試郵件，保存對應版本的結果；回應僅確認 SMTP 接受。 */
import { api } from '../../utils/api'
import { getApplication } from '../../services/application'
export default api(async () => {
  const app = getApplication()
  await app.sendTestEmail()
  const mailStatus = app.store.getSettings().mailStatus
  return { message: mailStatus.lastTest?.message ?? '测试邮件已交给邮件服务器。', mailStatus }
})
