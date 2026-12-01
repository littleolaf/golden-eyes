/** 檔案功能：校驗提醒建立請求；支援舊版完整條件及新版連續追蹤、一次性到價。相關檔案為 Store、shared/schemas.ts。 */
import { api, validatedBody } from '../../utils/api'
import { getApplication } from '../../services/application'
import { createAlertSchema } from '../../../shared/schemas'

export default api(async (event) => {
  const input = await validatedBody(event, createAlertSchema)
  const app = getApplication()
  return 'mode' in input
    ? app.store.createPriceAlert(input, app.timestamp())
    : app.store.saveRule(input, app.timestamp())
})
