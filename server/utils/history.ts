/** 檔案功能：舊日期參數轉成 UTC 邊界，並匯出保留的報價明細為含 BOM 的中文 CSV。輸入為歷史查詢與報價；如意金至多十次變價，積存金只匯出當日，日歸檔不混入明細。 */
import {
  PRODUCT_CODE,
  type ProductCode,
  type GoldQuote,
  type HistoryQuery,
} from '../../shared/types'
import { formatTime, productName } from '../../shared/format'
import { AppError } from '../services/errors'

function dateBoundary(value: string, end: boolean): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const date = new Date(`${value}T00:00:00+08:00`)
    if (
      !Number.isFinite(date.getTime()) ||
      new Date(date.getTime() + 8 * 3600000).toISOString().slice(0, 10) !== value
    )
      throw new AppError('INVALID_DATE', '请选择有效日期。')
    return new Date(date.getTime() + (end ? 86400000 : 0)).toISOString()
  }
  if (
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d{1,3})?(Z|[+-]\d{2}:\d{2})$/.test(value) ||
    !Number.isFinite(Date.parse(value))
  )
    throw new AppError('INVALID_DATE', '日期格式无效，请重新选择。')
  return new Date(value).toISOString()
}
/** 日期型结束参数包含整天；带时区的精确时间参数作为排除的右边界。 */
export function normalizeHistory(query: HistoryQuery): HistoryQuery {
  const from = query.from ? dateBoundary(query.from, false) : undefined
  const to = query.to ? dateBoundary(query.to, true) : undefined
  if (from && to && from >= to) throw new AppError('INVALID_RANGE', '开始日期不能晚于结束日期。')
  return { ...query, from, to }
}
export function historyCsv(
  rows: GoldQuote[],
  product: ProductCode = rows[0]?.product ?? PRODUCT_CODE,
): string {
  const ruyi = product === PRODUCT_CODE
  const cells = rows.map((row) => [
    productName(row.product),
    formatTime(row.collectedAt),
    (row.buyPriceCents / 100).toFixed(2),
    (row.redeemPriceCents / 100).toFixed(2),
    ...(ruyi
      ? [((row.buyPriceCents - row.redeemPriceCents) / 100).toFixed(2)]
      : [
          row.regularPriceCents == null ? '' : (row.regularPriceCents / 100).toFixed(2),
          row.highPriceCents == null ? '' : (row.highPriceCents / 100).toFixed(2),
          row.lowPriceCents == null ? '' : (row.lowPriceCents / 100).toFixed(2),
        ]),
    row.source === 'manual' ? '手动查价' : '自动查价',
  ])
  return (
    '\uFEFF' +
    [
      [
        '黄金产品',
        '报价时间（北京时间）',
        ruyi ? '买入价（元/克）' : '主动积存价（元/克）',
        '赎回价（元/克）',
        ...(ruyi
          ? ['价差（元/克）']
          : ['定投价（元/克）', '当日最高价（元/克）', '当日最低价（元/克）']),
        '采集方式',
      ],
      ...cells,
    ]
      .map((row) => row.map((cell) => `"${cell.replaceAll('"', '""')}"`).join(','))
      .join('\r\n')
  )
}
