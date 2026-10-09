/** 文件功能：查询指定黄金产品；共用后台执行锁，不限制连续两次查价的间隔。 */
import { api, validatedBody } from '../../utils/api'
import { getApplication } from '../../services/application'
import { refreshSchema } from '../../../shared/schemas'
export default api(async (event) => {
  const { product } = await validatedBody(event, refreshSchema)
  return getApplication().collect('manual', product)
})
