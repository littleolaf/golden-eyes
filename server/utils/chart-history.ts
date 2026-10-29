/**
 * 文件功能：从原始采集信息识别图表空档，压缩如意金的连续同价区间；不推断休市原因。
 * 输入输出：数据库记录与时间边界，返回空档和连续区间；关联 Store、shared/chart.ts 和图表测试。
 * 参数：采集容差为三倍当时的查价间隔，至少三分钟；旧数据只使用记录时间，不补造连续观察。
 */
import type { HistoryGap, ObservationRange } from '../../shared/types'

export interface ObservationRecord {
  id: number
  collectedAt: string
  observationSpans: string
  breakBefore: number | null
  continuityLimitMs: number
}
export interface RecordedGap extends HistoryGap {
  leftQuoteId: number
  rightQuoteId: number
}

/** 允许调度与重试的短暂延迟；使用采集当时的间隔，后续改频率不改变旧记录的判断。 */
export function continuityLimit(intervalMinutes: number): number {
  return Math.max(3, intervalMinutes * 3) * 60000
}

/** 未记录连续信息的旧报价仅证明采集时刻；不能将价格未变视作中间一直在查价。 */
export function observationRanges(record: ObservationRecord): ObservationRange[] {
  const ranges = JSON.parse(record.observationSpans) as ObservationRange[]
  return ranges.length ? ranges : [{ from: record.collectedAt, to: record.collectedAt }]
}

/** 同价且持续查价只延长最后区间；暂停、失败或过长间隔另起区间，报价编号与条数不变。 */
export function extendObservations(
  record: ObservationRecord,
  now: string,
  previousSuccess: string | null,
  connected: boolean,
): ObservationRange[] {
  const ranges = observationRanges(record)
  const last = ranges.at(-1)!
  if (connected && last.to === previousSuccess && now >= last.to) last.to = now
  else if (now > last.to) ranges.push({ from: now, to: now })
  return ranges
}

/** 缩减图表点之前检查全部原始区间，保留空档两端的真实报价编号，避免采样造成假断点。 */
export function observationGaps(records: Iterable<ObservationRecord>): RecordedGap[] {
  const gaps: RecordedGap[] = []
  let previous: { quoteId: number; to: string } | undefined
  for (const record of records) {
    for (const [index, range] of observationRanges(record).entries()) {
      if (previous) {
        const distance = Date.parse(range.from) - Date.parse(previous.to)
        if (
          distance > 0 &&
          (index > 0 || record.breakBefore === 1 || distance > record.continuityLimitMs)
        )
          gaps.push({
            from: previous.to,
            to: range.from,
            leftQuoteId: previous.quoteId,
            rightQuoteId: record.id,
          })
      }
      previous = { quoteId: record.id, to: range.to }
    }
  }
  return gaps
}

/** 将空档或已确认同价区间裁切至筛选范围；右边界不生成表格记录。 */
export function clipObservation(
  range: ObservationRange,
  from?: string,
  to?: string,
): ObservationRange | null {
  if (to && range.from >= to) return null
  const start = from && from > range.from ? from : range.from
  const end = to && to < range.to ? to : range.to
  return end >= start ? { from: start, to: end } : null
}
