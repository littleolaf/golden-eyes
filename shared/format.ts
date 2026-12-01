/** 檔案功能：將整數分轉為中文報價，統一產品、價種、條件與郵件狀態；供介面及郵件使用。 */
import {
  ACCUMULATION_PRODUCT_CODE,
  PRODUCTS,
  type ProductCode,
  type NotificationStatus,
  type PriceType,
  type RuleInput,
} from './types'
export function productName(product: ProductCode): string {
  return PRODUCTS.find((item) => item.code === product)!.name
}
export function formatPrice(cents?: number | null): string {
  return cents == null
    ? '—'
    : new Intl.NumberFormat('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(
        cents / 100,
      )
}
export function formatBytes(bytes: number): string {
  const units = ['字节', '千字节', '兆字节', '吉字节', '太字节']
  const index =
    bytes > 0 ? Math.min(units.length - 1, Math.floor(Math.log(bytes) / Math.log(1024))) : 0
  return `${new Intl.NumberFormat('zh-CN', { maximumFractionDigits: 1 }).format(bytes / 1024 ** index)} ${units[index]}`
}
export function formatTime(value?: string | null, short = false): string {
  if (!value) return '—'
  return new Intl.DateTimeFormat('zh-CN', {
    timeZone: 'Asia/Shanghai',
    ...(short ? {} : { year: 'numeric' }),
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: short ? undefined : '2-digit',
    hour12: false,
  }).format(new Date(value))
}
/** 将十进制输入直接换算为分，避免浮点乘法产生一分钱误差。 */
export function parsePriceInput(value: string): number | null {
  if (!/^\d+(\.\d{1,2})?$/.test(value.trim())) return null
  const [whole = '', fraction = ''] = value.trim().split('.')
  const cents = Number(whole) * 100 + Number(fraction.padEnd(2, '0'))
  return Number.isSafeInteger(cents) && cents > 0 ? cents : null
}
/** 依產品標示買入類價格，供介面及通知共用。 */
export function priceTypeLabel(type: PriceType, product?: ProductCode): string {
  if (type === 'redeem') return '赎回价'
  return product === ACCUMULATION_PRODUCT_CODE ? '主动积存价' : '买入价'
}
export const notificationLabels: Record<NotificationStatus, string> = {
  pending: '等待发送',
  sending: '正在发送',
  sent: '已交给邮件服务器',
  failed: '发送失败',
  uncertain: '待确认',
  not_configured: '未配置邮件',
  cancelled: '已取消发送',
}
export function ruleConditionLabel(rule: RuleInput): string {
  if (rule.condition === 'between')
    return `${formatPrice(rule.minCents)} 至 ${formatPrice(rule.maxCents)} 元/克（含两端）`
  return `${rule.condition === 'gte' ? '不低于' : '不高于'} ${formatPrice(rule.thresholdCents)} 元/克`
}
