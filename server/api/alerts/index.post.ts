/** 文件功能：校验后新增提醒，并从最后成功报价建立比较起点。 */
import { api, validatedBody } from '../../utils/api'
import { ruleSchema } from '../../../shared/schemas'
import { getApplication } from '../../services/application'
export default api(async (event) => {
  const rule = await validatedBody(event, ruleSchema)
  const app = getApplication()
  return app.store.saveRule(rule, app.timestamp())
})
