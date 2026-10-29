/** 文件功能：前后端共享数据类型；价格一律使用整数分，时间一律保存 UTC，SMTP 密码仅存在服务端。 */
export const PRODUCT_CODE = '080020000501'
export const ACCUMULATION_PRODUCT_CODE = '080020000521'
export const PRODUCT_CODES = [PRODUCT_CODE, ACCUMULATION_PRODUCT_CODE] as const
export type ProductCode = (typeof PRODUCT_CODES)[number]
export const PRODUCTS = [
  { code: PRODUCT_CODE, name: '如意金积存', tranCode: 'A00505' },
  { code: ACCUMULATION_PRODUCT_CODE, name: '积存金', tranCode: 'A00622' },
] as const
export type PriceType = 'buy' | 'redeem'
export type Condition = 'gte' | 'lte' | 'between'
export type QuoteSource = 'manual' | 'scheduled'
export type NotificationStatus =
  'pending' | 'sending' | 'sent' | 'failed' | 'uncertain' | 'not_configured' | 'cancelled'
export interface CollectedQuote {
  buyPriceCents: number
  redeemPriceCents: number
  regularPriceCents?: number | null
  highPriceCents?: number | null
  lowPriceCents?: number | null
}
export interface GoldQuote extends CollectedQuote {
  id: number
  product: ProductCode
  collectedAt: string
  source: QuoteSource
}
export interface RuleInput {
  product: ProductCode
  name: string
  priceType: PriceType
  condition: Condition
  enabled: boolean
  thresholdCents?: number
  minCents?: number
  maxCents?: number
}
export interface AlertRule extends RuleInput {
  id: number
  createdAt: string
  updatedAt: string
  lastTriggeredAt: string | null
}
export interface AppSettings {
  monitoringEnabled: boolean
  collectionIntervalMinutes: number
  smtpHost: string
  smtpPort: number
  smtpSecurity: 'tls' | 'starttls'
  smtpUser: string
  smtpPasswordConfigured: boolean
  fromAddress: string
  recipientAddress: string
}
export type SettingsInput = Partial<Omit<AppSettings, 'smtpPasswordConfigured'>> & {
  smtpPassword?: string
  clearSmtpPassword?: boolean
}
export interface MonitorState {
  nextRunAt: string | null
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  lastManualRequestedAt: string | null
  isCollecting: boolean
  collectionBusy: boolean
  automaticCollectionAvailable: boolean
  active: boolean
}
export interface Overview {
  product: ProductCode
  quote: GoldQuote | null
  monitor: MonitorState
  settings: AppSettings
  enabledRuleCount: number
  totalQuoteCount: number
  latestNotification: NotificationEvent | null
  products: { product: ProductCode; quote: GoldQuote | null; monitor: MonitorState }[]
}
export interface NotificationEvent {
  product: ProductCode
  id: number
  ruleId: number
  quoteId: number
  ruleName: string
  priceType: PriceType
  conditionLabel: string
  previousPriceCents: number
  priceCents: number
  collectedAt: string
  createdAt: string
  status: NotificationStatus
  attemptCount: number
  lastError: string | null
  nextAttemptAt: string | null
  sentAt: string | null
}
export interface HistoryQuery {
  product: ProductCode
  from?: string
  to?: string
  page: number
  pageSize: number
  onlyChanged: boolean
  view: 'list' | 'chart'
  format: 'json' | 'csv'
}
export interface HistoryResponse {
  product: ProductCode
  rows: GoldQuote[]
  total: number
  page: number
  pageSize: number
  from?: string
  to?: string
  observedUntil?: string | null
  chart?: HistoryChartData
}
/** 图表专用连续采集信息；空档与已确认的同价区间不计入历史条数或导出。 */
export interface ObservationRange {
  from: string
  to: string
}
export type HistoryGap = ObservationRange
export interface QuoteObservation extends ObservationRange {
  quoteId: number
}
export interface HistoryChartData {
  gaps: HistoryGap[]
  observations: QuoteObservation[]
}
export interface NotificationsResponse {
  product?: ProductCode
  rows: NotificationEvent[]
  total: number
  page: number
  pageSize: number
}
export type HistoryPreset = 'week' | 'month' | 'year' | 'threeYears' | 'fiveYears' | 'all'
export interface StorageStats {
  totalBytes: number
  databaseBytes: number
  auxiliaryBytes: number
  reusableBytes: number
  quoteCount: number
  notificationCount: number
  products: {
    product: ProductCode
    count: number
    oldestAt: string | null
    newestAt: string | null
  }[]
  checkedAt: string
}
export interface HistoryCleanupFilter {
  product: ProductCode | 'all'
  before: string
  includeCompletedNotifications: boolean
}
export interface HistoryCleanupPreview extends HistoryCleanupFilter {
  quoteCount: number
  notificationCount: number
  protectedQuoteCount: number
}
export interface HistoryCleanupInput extends HistoryCleanupFilter {
  confirmed: true
  expectedQuoteCount: number
  expectedNotificationCount: number
}
export interface HistoryCleanupResult {
  deletedQuoteCount: number
  deletedNotificationCount: number
  stats: StorageStats
}
