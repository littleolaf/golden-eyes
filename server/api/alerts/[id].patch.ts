/** 文件功能：更新完整规则或单独启停；条件修改与重新启用重建比较起点。 */
import { z } from 'zod'
import { api, readId, validatedBody } from '../../utils/api'
import { ruleSchema } from '../../../shared/schemas'
import { getApplication } from '../../services/application'
import { AppError } from '../../services/errors'
export default api(async (event) => {
  const id = readId(event)
  const input = await validatedBody(
    event,
    z.union([z.object({ enabled: z.boolean() }).strict(), ruleSchema]),
  )
  const app = getApplication()
  const existing = app.store.getRule(id)
  if (!existing) throw new AppError('RULE_NOT_FOUND', '这条提醒已不存在。', 404)
  const rule =
    'name' in input
      ? input
      : ruleSchema.parse({
          product: existing.product,
          name: existing.name,
          priceType: existing.priceType,
          condition: existing.condition,
          ...(existing.condition === 'between'
            ? { minCents: existing.minCents, maxCents: existing.maxCents }
            : { thresholdCents: existing.thresholdCents }),
          ...input,
        })
  return app.store.saveRule(rule, app.timestamp(), id)
})
