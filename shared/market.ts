/**
 * 檔案功能：行情價格取值、周月 OHLC、均線、分時斷點及摘要的純函式。
 * 輸入：整數分報價、日歸檔與真實空檔；輸出：顯示資料，不修改來源、不補造缺失交易日。
 * 相關檔案：market-archive.ts、useGoldChart.ts、PriceChart.client.vue、market.test.ts。
 * 可調整參數：MA_PERIODS 為各 K 線周期的收盤均線長度；不足完整周期回傳 null。
 */
import type {
  CollectedQuote,
  DailyBar,
  GoldQuote,
  HistoryGap,
  MarketChartResponse,
  MarketMode,
  MarketPriceType,
} from './types'
import { calendarDay } from './dates'

export const MA_PERIODS = [5, 10, 20, 60] as const
export const marketPriceLabels: Record<MarketPriceType, string> = {
  buy: '主动积存价',
  redeem: '赎回价',
  regular: '定投价',
}
export interface PeriodBar extends DailyBar {
  endDay: string
}

/** 對應價格不可用時保留空值，不能借用另一個價格口徑。 */
export function marketPrice(
  quote: CollectedQuote | null | undefined,
  type: MarketPriceType,
): number | null {
  if (!quote) return null
  return (
    (type === 'buy'
      ? quote.buyPriceCents
      : type === 'redeem'
        ? quote.redeemPriceCents
        : quote.regularPriceCents) ?? null
  )
}

/** 銀行明確提供所屬日時優先使用；舊資料才回退到北京採集日期。 */
export function quoteMarketDay(quote: GoldQuote, type: MarketPriceType): string {
  return (
    (type === 'regular' ? quote.regularDate : quote.activeDate) ||
    calendarDay(new Date(quote.collectedAt))
  )
}

/** 09:00 至 23:00 的有效本地採樣；23:00 該分鐘允許調度秒數誤差。 */
export function inMarketSession(at: string): boolean {
  const local = new Date(Date.parse(at) + 8 * 3600000)
  const minute = local.getUTCHours() * 60 + local.getUTCMinutes()
  return minute >= 540 && minute <= 1380
}

/** 周一或月首為分組鍵；缺失日期不產生額外 K 線。 */
export function periodDay(day: string, mode: Exclude<MarketMode, 'intraday'>): string {
  if (mode === 'day') return day
  if (mode === 'month') return `${day.slice(0, 7)}-01`
  const date = new Date(`${day}T00:00:00Z`)
  date.setUTCDate(date.getUTCDate() - ((date.getUTCDay() + 6) % 7))
  return date.toISOString().slice(0, 10)
}

/** 先按日期排序再聚合，保留真實首末採樣時間、最高最低及累計樣本數。 */
export function aggregateBars(
  daily: DailyBar[],
  mode: Exclude<MarketMode, 'intraday'>,
  type: MarketPriceType,
): PeriodBar[] {
  const result = new Map<string, PeriodBar>()
  for (const bar of daily
    .filter((item) => item.priceType === type)
    .sort((a, b) => a.day.localeCompare(b.day))) {
    const day = periodDay(bar.day, mode)
    const previous = result.get(day)
    if (!previous) result.set(day, { ...bar, day, endDay: bar.day })
    else {
      previous.closeCents = bar.closeCents
      previous.highCents = Math.max(previous.highCents, bar.highCents)
      previous.lowCents = Math.min(previous.lowCents, bar.lowCents)
      previous.lastAt = bar.lastAt
      previous.endDay = bar.day
      previous.sampleCount += bar.sampleCount
      if (bar.highLowSource === 'bank') previous.highLowSource = 'bank'
    }
  }
  return [...result.values()]
}

/** 每條均線使用對應圖表周期的完整收盤窗口；只在顯示層由分換算成元。 */
export function movingAverages(bars: DailyBar[]): Record<number, (number | null)[]> {
  return Object.fromEntries(
    MA_PERIODS.map((period) => {
      let sum = 0
      return [
        period,
        bars.map((bar, index) => {
          sum += bar.closeCents
          if (index >= period) sum -= bars[index - period]!.closeCents
          return index + 1 < period ? null : sum / period / 100
        }),
      ]
    }),
  )
}

/** 分時保留真實時間；空檔插入空值，不用零價或跨缺口連線。 */
export function intradayPoints(
  rows: GoldQuote[],
  type: MarketPriceType,
  gaps: HistoryGap[],
  day?: string,
): [number, number | null][] {
  return [
    ...rows.map((row): [number, number | null] => {
      const value = day && quoteMarketDay(row, type) !== day ? null : marketPrice(row, type)
      return [Date.parse(row.collectedAt), value === null ? null : value / 100]
    }),
    ...gaps.map((gap): [number, null] => [(Date.parse(gap.from) + Date.parse(gap.to)) / 2, null]),
  ].sort((a, b) => a[0] - b[0])
}

/** 摘要以最新報價所屬日尋找前一個有資料日，並回傳基準日期，避免將更早資料稱作昨日官方收盤。 */
export function marketSummary(data: MarketChartResponse | null | undefined, type: MarketPriceType) {
  const day = data?.latest ? quoteMarketDay(data.latest, type) : data?.day
  const bars = (data?.bars ?? [])
    .filter((bar) => bar.priceType === type)
    .sort((a, b) => a.day.localeCompare(b.day))
  const current = bars.find((bar) => bar.day === day)
  const previous = bars.filter((bar) => day && bar.day < day).at(-1)
  const price = marketPrice(data?.latest, type)
  const change = price != null && previous ? price - previous.closeCents : null
  return {
    day,
    price,
    current,
    previous,
    change,
    changePercent: change != null && previous ? (change / previous.closeCents) * 100 : null,
  }
}
