/** 檔案功能：純函式比較報價與提醒條件，輸出觸發時使用的比較值；供 Store 在採集交易內使用。 */
import type { AlertRule, CollectedQuote, PriceType, RuleInput } from '../../shared/types'

export function monitoredPrice(quote: CollectedQuote, type: PriceType): number {
  return type === 'buy' ? quote.buyPriceCents : quote.redeemPriceCents
}

/** 固定門檻與舊規則的區間均包含邊界。 */
export function matchesRule(rule: RuleInput, price: number): boolean {
  if (rule.condition === 'gte') return price >= rule.thresholdCents!
  if (rule.condition === 'lte') return price <= rule.thresholdCents!
  return price >= rule.minCents! && price <= rule.maxCents!
}

/** 回傳事件的比較值；連續追蹤要求嚴格創新低或新高，一次性提醒以持久化完成狀態鎖定。 */
export function triggerReference(
  rule: AlertRule,
  baseline: number | null,
  price: number,
): number | null {
  if (rule.mode === 'trailing') {
    if (baseline === null) return null
    const reached = rule.priceType === 'buy' ? price < baseline : price > baseline
    return reached ? baseline : null
  }
  if (rule.mode === 'once') {
    return !rule.completedAt && matchesRule(rule, price) ? rule.thresholdCents! : null
  }
  return baseline !== null && baseline !== price && matchesRule(rule, price) ? baseline : null
}
