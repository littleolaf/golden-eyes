/** 文件功能：只读预览指定产品、北京时间日期之前的清理范围与受保护条数。 */
import { api, validatedBody } from '../../utils/api'
import { cleanupPreviewSchema } from '../../../shared/schemas'
import { getApplication } from '../../services/application'
export default api(async (event) =>
  getApplication().store.previewCleanup(await validatedBody(event, cleanupPreviewSchema)),
)
