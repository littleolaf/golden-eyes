/** 檔案功能：驗證行情純計算的周月邊界、均線預熱、價格隔離及分時缺口；只用固定樣本，不連網、不啟動服務。相關檔案：shared/market.ts、useGoldChart。 */
import { describe, expect, it } from 'vitest'
import {
  aggregateBars,
  inMarketSession,
  intradayPoints,
  marketPrice,
  marketSummary,
  movingAverages,
} from '../shared/market'
import { historyRange } from '../shared/dates'
import {
  ACCUMULATION_PRODUCT_CODE,
  type DailyBar,
  type GoldQuote,
  type MarketChartResponse,
} from '../shared/types'

/** 建立整數分日 K 固定樣本；不同口徑保持獨立。 */
function bar(day: string, close = 90000, priceType: DailyBar['priceType'] = 'buy'): DailyBar {
  return {
    day,
    priceType,
    openCents: close - 100,
    closeCents: close,
    highCents: close + 200,
    lowCents: close - 200,
    firstAt: `${day}T01:00:00.000Z`,
    lastAt: `${day}T14:59:00.000Z`,
    sampleCount: 3,
    highLowSource: 'sample',
  }
}
function quote(at: string, value = 90000): GoldQuote {
  return {
    id: 1,
    product: ACCUMULATION_PRODUCT_CODE,
    collectedAt: at,
    source: 'scheduled',
    buyPriceCents: value,
    redeemPriceCents: value - 1000,
  }
}

describe('行情周期与价格', () => {
  it('周一分组，跨年周仍正确；乱序输入不被修改，不生成缺失日K', () => {
    const input = [
      bar('2026-01-05', 93000),
      bar('2025-12-31', 91000),
      bar('2025-12-29', 90000),
      bar('2025-12-30', 70000, 'redeem'),
    ]
    const before = structuredClone(input)
    const result = aggregateBars(input, 'week', 'buy')
    expect(result.map((item) => item.day)).toEqual(['2025-12-29', '2026-01-05'])
    expect(result[0]).toMatchObject({
      openCents: 89900,
      closeCents: 91000,
      highCents: 91200,
      lowCents: 89800,
      sampleCount: 6,
      endDay: '2025-12-31',
    })
    expect(input).toEqual(before)
  })
  it('月K按自然月，当前月也能聚合，三种价格不串用', () => {
    const input = [
      bar('2026-09-30', 90000),
      bar('2026-10-01', 91000),
      bar('2026-10-29', 93000),
      bar('2026-10-29', 87000, 'redeem'),
      bar('2026-10-29', 89000, 'regular'),
    ]
    expect(aggregateBars(input, 'month', 'buy').map((item) => [item.day, item.closeCents])).toEqual(
      [
        ['2026-09-01', 90000],
        ['2026-10-01', 93000],
      ],
    )
    expect(aggregateBars(input, 'month', 'redeem')[0]?.closeCents).toBe(87000)
    expect(aggregateBars(input, 'month', 'regular')[0]?.closeCents).toBe(89000)
  })
  it('MA5/10/20/60 使用完整收盘窗口，缩放前保留预热，小样本不补值', () => {
    const input = Array.from({ length: 61 }, (_, index) =>
      bar(new Date(Date.UTC(2026, 0, index + 1)).toISOString().slice(0, 10), 10000 + index * 100),
    )
    const result = movingAverages(input)
    expect(result[5]!.slice(0, 4)).toEqual([null, null, null, null])
    expect(result[5]![4]).toBe(102)
    expect(result[60]![58]).toBeNull()
    expect(result[60]![59]).toBe(129.5)
    expect(result[5]![60]).toBe(158)
    expect(result[10]![9]).toBe(104.5)
    expect(result[20]![19]).toBe(109.5)
  })
  it('定投价缺失时不借用主动积存价或零价', () => {
    const value = quote('2026-10-29T01:00:00.000Z')
    expect(marketPrice(value, 'regular')).toBeNull()
    expect(marketPrice(value, 'redeem')).toBe(89000)
    expect(aggregateBars([bar('2026-10-29')], 'day', 'regular')).toEqual([])
  })
  it('分时插入真实空点而非零价，来源报价不改变', () => {
    const rows = [
      quote('2026-10-29T01:00:00.000Z'),
      { ...quote('2026-10-29T03:00:00.000Z', 91000), id: 2 },
    ]
    const result = intradayPoints(rows, 'buy', [
      { from: rows[0]!.collectedAt, to: rows[1]!.collectedAt },
    ])
    expect(result.map((point) => point[1])).toEqual([900, null, 910])
    expect(intradayPoints(rows, 'regular', []).every((point) => point[1] === null)).toBe(true)
    expect(rows).toHaveLength(2)
  })
  it('09:00—23:00 按北京时间判断；开盘前与23:01不计入日K', () => {
    expect(inMarketSession('2026-10-29T00:59:59Z')).toBe(false)
    expect(inMarketSession('2026-10-29T01:00:00Z')).toBe(true)
    expect(inMarketSession('2026-10-29T15:00:20Z')).toBe(true)
    expect(inMarketSession('2026-10-29T15:01:00Z')).toBe(false)
  })
  it('不同口径分别校验行情日，过期报价形成空点而不跨过它连线', () => {
    const rows = [
      quote('2026-10-29T01:00:00.000Z'),
      {
        ...quote('2026-10-29T01:01:00.000Z'),
        activeDate: '2026-10-28',
        regularDate: '2026-10-29',
        regularPriceCents: 90500,
      },
      quote('2026-10-29T01:02:00.000Z', 91000),
    ]
    expect(intradayPoints(rows, 'buy', [], '2026-10-29').map((point) => point[1])).toEqual([
      900,
      null,
      910,
    ])
    expect(intradayPoints(rows, 'regular', [], '2026-10-29').map((point) => point[1])).toEqual([
      null,
      905,
      null,
    ])
  })
  it('前收使用前一条有效日K，明确基准日期；没有基准显示空值', () => {
    const data: MarketChartResponse = {
      product: ACCUMULATION_PRODUCT_CODE,
      mode: 'daily',
      range: 'month',
      day: '2026-10-29',
      latest: quote('2026-10-29T01:00:00.000Z', 91000),
      rows: [],
      bars: [bar('2026-10-26', 90000), bar('2026-10-29', 91000)],
      chart: { gaps: [], observations: [] },
      observedUntil: null,
    }
    expect(marketSummary(data, 'buy')).toMatchObject({
      change: 1000,
      changePercent: (1000 / 90000) * 100,
      previous: { day: '2026-10-26' },
    })
    expect(marketSummary({ ...data, bars: [bar('2026-10-29')] }, 'buy').change).toBeNull()
    expect(marketSummary(data, 'regular').price).toBeNull()
  })
  it('三个月按日历回退，处理月底与闰年', () => {
    expect(historyRange('threeMonths', new Date('2026-05-31T01:00:00Z'))).toEqual({
      from: '2026-02-28',
      to: '2026-05-31',
    })
    expect(historyRange('year', new Date('2024-02-29T01:00:00Z')).from).toBe('2023-02-28')
  })
})
