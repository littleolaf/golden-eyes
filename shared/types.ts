/** 檔案功能：前後端報價、日歸檔、圖表及提醒介面；價格為整數分、時間為 UTC，銀行行情日期保留原日曆日期。相關檔案：market.ts、Store、useGoldHistory。注意：SMTP 密碼僅留服務端，提醒可脫離已收縮的明細。 */
export const PRODUCT_CODE = '080020000501'
export const ACCUMULATION_PRODUCT_CODE = '080020000521'
export const PRODUCT_CODES = [PRODUCT_CODE, ACCUMULATION_PRODUCT_CODE] as const
export type ProductCode = (typeof PRODUCT_CODES)[number]
export const PRODUCTS = [
  { code: PRODUCT_CODE, name: '如意金积存', tranCode: 'A00505' },
  { code: ACCUMULATION_PRODUCT_CODE, name: '积存金', tranCode: 'A00622' },
] as const
export type PriceType = 'buy' | 'redeem'
export type AlertMode = 'legacy' | 'trailing' | 'once'
export type NewAlertMode = Exclude<AlertMode, 'legacy'>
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
  activeDate?: string | null
  regularDate?: string | null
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
export interface PriceAlertInput {
  product: ProductCode
  priceType: PriceType
  mode: NewAlertMode
  thresholdCents: number
  enabled: boolean
}
export type RuleUpdate = { enabled: boolean } | { thresholdCents: number } | { rearm: true }
export interface AlertRule extends RuleInput {
  id: number
  mode: AlertMode
  referenceCents: number | null
  completedAt: string | null
  createdAt: string
  updatedAt: string
  lastTriggeredAt: string | null
}
export interface MailTestResult {
  testedAt: string
  outcome: 'accepted' | 'failed' | 'uncertain'
  message: string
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
  mailStatus: { configured: boolean; lastTest: MailTestResult | null }
}
export type SettingsInput = Partial<Omit<AppSettings, 'smtpPasswordConfigured' | 'mailStatus'>> & {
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
  ruleMode: AlertMode
  deliveryBatchId: string | null
  quoteId: number | null
  ruleName: string
  priceType: PriceType
  conditionLabel: string
  previousPriceCents: number
  priceCents: number
  /** 觸發當時另一個價種的價格。無法從舊紀錄回填時為空。 */
  counterpartPriceCents: number | null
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
  day?: string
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
export type HistoryPreset =
  'week' | 'month' | 'threeMonths' | 'year' | 'threeYears' | 'fiveYears' | 'all'
export type MarketRange = 'month' | 'threeMonths' | 'year' | 'threeYears' | 'fiveYears'
export type MarketPriceType = PriceType | 'regular'
export type MarketMode = 'intraday' | 'day' | 'week' | 'month'
/** 每個價格口徑獨立的一日 OHLC；首末時間和高低價來源用於揭示本地採樣範圍。 */
export interface DailyBar {
  day: string
  priceType: MarketPriceType
  openCents: number
  closeCents: number
  highCents: number
  lowCents: number
  firstAt: string
  lastAt: string
  sampleCount: number
  highLowSource: 'sample' | 'bank'
}
export interface MarketChartQuery {
  product: ProductCode
  mode: 'daily' | 'intraday'
  range: MarketRange
}
export interface MarketChartResponse extends MarketChartQuery {
  day: string
  latest: GoldQuote | null
  rows: GoldQuote[]
  bars: DailyBar[]
  chart: HistoryChartData
  observedUntil: string | null
}
export interface StorageStats {
  totalBytes: number
  databaseBytes: number
  auxiliaryBytes: number
  reusableBytes: number
  quoteCount: number
  archiveCount: number
  notificationCount: number
  products: {
    product: ProductCode
    count: number
    oldestAt: string | null
    newestAt: string | null
    archiveCount: number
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
