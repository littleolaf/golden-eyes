/** 文件功能：按页读取通知事件和发送状态，保留删除规则后的历史。 */
import { getQuery } from 'h3'
import { z } from 'zod'
import { api } from '../../utils/api'
import { getApplication } from '../../services/application'
import { productSchema } from '../../../shared/schemas'
import { PRODUCT_CODE } from '../../../shared/types'
export default api((event) => {
  const query = z
    .object({
      product: productSchema.default(PRODUCT_CODE),
      page: z.coerce.number().int().positive().default(1),
      pageSize: z.coerce.number().int().min(1).max(100).default(30),
    })
    .strict()
    .parse(getQuery(event))
  return getApplication().store.notifications(query.page, query.pageSize, query.product)
})
