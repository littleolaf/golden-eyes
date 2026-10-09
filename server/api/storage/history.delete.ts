/** 文件功能：校验明确确认和预览条数，在空闲时事务清理历史；受保护的报价、提醒和设置保留。 */
import { api, validatedBody } from '../../utils/api'
import { cleanupSchema } from '../../../shared/schemas'
import { getApplication } from '../../services/application'
export default api(async (event) =>
  getApplication().cleanupHistory(await validatedBody(event, cleanupSchema)),
)
