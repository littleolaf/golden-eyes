/** 檔案功能：北京時間日曆與圖表範圍；月年回退處理月底、閏年。輸入為日期或快捷範圍，輸出日曆日期與 UTC 邊界；清理不包含所選當天。 */
import type { HistoryPreset } from './types'

export function calendarDay(now = new Date()): string {
  return new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10)
}
export function validCalendarDay(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false
  const date = new Date(`${value}T00:00:00Z`)
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value
}
/** 将已校验日期转换为北京时间零点对应的 UTC 时间。 */
export function dayBoundary(value: string): string {
  if (!validCalendarDay(value)) throw new Error('请选择有效日期。')
  return new Date(`${value}T00:00:00+08:00`).toISOString()
}
/** 七天包含今天；月和年采用日历回退，全部记录不指定开始日期。 */
export function historyRange(
  preset: HistoryPreset,
  now = new Date(),
): { from?: string; to: string } {
  const to = calendarDay(now)
  if (preset === 'all') return { to }
  const date = new Date(`${to}T00:00:00Z`)
  if (preset === 'week') date.setUTCDate(date.getUTCDate() - 6)
  else {
    const day = date.getUTCDate()
    date.setUTCDate(1)
    if (preset === 'month' || preset === 'threeMonths')
      date.setUTCMonth(date.getUTCMonth() - (preset === 'month' ? 1 : 3))
    else
      date.setUTCFullYear(
        date.getUTCFullYear() - (preset === 'year' ? 1 : preset === 'threeYears' ? 3 : 5),
      )
    const lastDay = new Date(
      Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0),
    ).getUTCDate()
    date.setUTCDate(Math.min(day, lastDay))
  }
  return { from: date.toISOString().slice(0, 10), to }
}
