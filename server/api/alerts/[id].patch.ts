/** 檔案功能：校驗提醒更新請求；可啟停、重設基準、修改目標、再次啟用，或更新舊版完整條件。 */
import { api, readId, validatedBody } from '../../utils/api'
import { updateAlertSchema } from '../../../shared/schemas'
import { getApplication } from '../../services/application'

export default api(async (event) => {
  const id = readId(event)
  const input = await validatedBody(event, updateAlertSchema)
  const app = getApplication()
  return 'name' in input
    ? app.store.saveRule(input, app.timestamp(), id)
    : app.store.updateRule(id, input, app.timestamp())
})
