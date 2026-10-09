/** 文件功能：纯函数判断所监控价格是否变动且达到条件；与数据库、网络无关，测试见 tests。 */
import type { CollectedQuote, PriceType, RuleInput } from '../../shared/types'
export function monitoredPrice(quote: CollectedQuote, type: PriceType): number {
  return type === 'buy' ? quote.buyPriceCents : quote.redeemPriceCents
}
export function matchesRule(rule: RuleInput, price: number): boolean {
  if (rule.condition === 'gte') return price >= rule.thresholdCents!
  if (rule.condition === 'lte') return price <= rule.thresholdCents!
  return price >= rule.minCents! && price <= rule.maxCents!
}
export function shouldNotify(rule: RuleInput, previous: number | null, current: number): boolean {
  return previous !== null && previous !== current && matchesRule(rule, current)
}
