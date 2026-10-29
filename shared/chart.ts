/**
 * 檔案功能：保留的舊時間線轉換工具，將真實報價和已確認觀察轉成空點資料；新行情圖表改用 shared/market.ts。
 * 输入输出：采样报价、服务端空档和筛选边界，输出双价格点及空档；空点不代表零价，也不写入历史。
 * 相關檔案：chart-history.ts、舊介面相容資料；缺少空檔欄位時保守以三分鐘斷線。
 */
import type { GoldQuote, HistoryChartData, HistoryGap } from './types'

export interface TimelinePoint {
  timestamp: number
  buyPriceCents: number | null
  redeemPriceCents: number | null
  recordedAt?: string
  symbolSize: number
}

/** 原始报价与确认过的同价区间均保留时间含义；服务端空档优先，不能对采样后的间隔重新判断。 */
export function priceTimeline(
  rows: GoldQuote[],
  chart?: HistoryChartData,
  from?: string,
  to?: string,
): { points: TimelinePoint[]; gaps: HistoryGap[] } {
  const start = from ? Date.parse(from) : -Infinity
  const end = to ? Date.parse(to) : Infinity
  const values = new Map<string, TimelinePoint>()
  const quotes = new Map(rows.map((row) => [row.id, row]))
  const addValue = (row: GoldQuote, timestamp: number) => {
    if (timestamp < start || timestamp > end) return
    values.set(`${timestamp}:${row.id}`, {
      timestamp,
      buyPriceCents: row.buyPriceCents,
      redeemPriceCents: row.redeemPriceCents,
      recordedAt: row.collectedAt,
      symbolSize: 0,
    })
  }
  for (const row of rows) addValue(row, Date.parse(row.collectedAt))
  for (const range of chart?.observations ?? []) {
    const row = quotes.get(range.quoteId)
    if (!row) continue
    addValue(row, Math.max(start, Date.parse(range.from)))
    addValue(row, Math.min(end, Date.parse(range.to)))
  }
  const ordered = [...values.values()].sort((a, b) => a.timestamp - b.timestamp)
  if (!ordered.length) return { points: [], gaps: [] }
  // 仅用于旧响应的保守兼容；新响应即使 gaps 为空，也不能把正常的长范围采样误判为停采。
  const gaps =
    chart?.gaps ??
    rows.slice(1).flatMap((row, index) => {
      const previous = rows[index]!
      return Date.parse(row.collectedAt) - Date.parse(previous.collectedAt) > 180000
        ? [{ from: previous.collectedAt, to: row.collectedAt }]
        : []
    })
  const visibleGaps = gaps.flatMap((gap) => {
    const gapFrom = Math.max(start, ordered[0]!.timestamp, Date.parse(gap.from))
    const gapTo = Math.min(end, ordered.at(-1)!.timestamp, Date.parse(gap.to))
    return gapTo > gapFrom
      ? [{ from: new Date(gapFrom).toISOString(), to: new Date(gapTo).toISOString() }]
      : []
  })
  const points: TimelinePoint[] = [
    ...ordered,
    ...visibleGaps.map((gap) => ({
      timestamp: (Date.parse(gap.from) + Date.parse(gap.to)) / 2,
      buyPriceCents: null,
      redeemPriceCents: null,
      symbolSize: 0,
    })),
  ].sort((a, b) => a.timestamp - b.timestamp)
  for (const [index, point] of points.entries()) {
    if (point.buyPriceCents === null) continue
    const left = points[index - 1]
    const right = points[index + 1]
    // 空档两侧只有单个报价时仍可看见记录点；密集曲线不堆叠圆点。
    if ((!left || left.buyPriceCents === null) && (!right || right.buyPriceCents === null))
      point.symbolSize = 6
  }
  return { points, gaps: visibleGaps }
}
