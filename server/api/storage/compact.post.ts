/** 文件功能：用户主动整理数据文件以释放可复用空间；不删除业务记录，忙碌时返回中文提示。 */
import { z } from 'zod'
import { api, validatedBody } from '../../utils/api'
import { getApplication } from '../../services/application'
export default api(async (event) => {
  await validatedBody(event, z.object({}).strict())
  return getApplication().compactStorage()
})
