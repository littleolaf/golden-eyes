/** 文件功能：验证采集空档、如意金同价连续观察、旧库保守升级与采样边缘；使用临时库、固定时间，不访问银行或真实历史。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import Database from 'better-sqlite3'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Store } from '../server/database/store'
import { migrations } from '../server/database/migrations'
import { priceTimeline } from '../shared/chart'
import { continuityLimit } from '../server/utils/chart-history'
import {
  PRODUCT_CODE,
  ACCUMULATION_PRODUCT_CODE,
  type HistoryQuery,
  type ProductCode,
  type GoldQuote,
} from '../shared/types'

let directory: string
let store: Store
const base = Date.parse('2026-10-09T04:00:00.000Z')
const at = (minutes: number) => new Date(base + minutes * 60000).toISOString()
const prices = (value = 90000) => ({ buyPriceCents: value, redeemPriceCents: value - 2000 })
const query: HistoryQuery = {
  product: ACCUMULATION_PRODUCT_CODE,
  page: 1,
  pageSize: 50,
  onlyChanged: false,
  view: 'chart',
  format: 'json',
}
/** 将 API 输出直接交给图表数据转换，验证查询与绘图共同保留空档。 */
function timeline(product: ProductCode = ACCUMULATION_PRODUCT_CODE) {
  const history = store.history({ ...query, product })
  return { history, ...priceTimeline(history.rows, history.chart, history.from, history.to) }
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'golden-eyes-chart-'))
  store = new Store(join(directory, 'chart.sqlite3'))
})
afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('真实采集与空档', () => {
  it('保持真实时间轴，长时间停采在两种价格之间插入空点，不补零价', () => {
    store.commitQuote(prices(90000), 'scheduled', at(0), ACCUMULATION_PRODUCT_CODE)
    store.commitQuote(prices(90500), 'scheduled', at(1440), ACCUMULATION_PRODUCT_CODE)
    const result = timeline()
    expect(result.gaps).toEqual([{ from: at(0), to: at(1440) }])
    expect(result.points.map((point) => point.timestamp)).toEqual([
      base,
      base + 720 * 60000,
      base + 1440 * 60000,
    ])
    expect(result.points[1]).toMatchObject({ buyPriceCents: null, redeemPriceCents: null })
    expect(
      result.points
        .filter((point) => point.buyPriceCents !== null)
        .every((point) => point.symbolSize === 6),
    ).toBe(true)
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(2)
  })
  it('一分钟频率允许三分钟短暂延迟，但超过容差会断线', () => {
    for (const minute of [0, 3, 7])
      store.commitQuote(prices(), 'scheduled', at(minute), ACCUMULATION_PRODUCT_CODE)
    expect(timeline().gaps).toEqual([{ from: at(3), to: at(7) }])
    expect(continuityLimit(1)).toBe(180000)
    expect(continuityLimit(60)).toBe(10800000)
  })
  it('已知采集失败即使短于容差也断线，另一产品不受影响', () => {
    for (const product of [PRODUCT_CODE, ACCUMULATION_PRODUCT_CODE] as const)
      store.commitQuote(prices(), 'scheduled', at(0), product)
    store.markCollectionFailure('模拟采集失败', at(0.5), ACCUMULATION_PRODUCT_CODE)
    for (const product of [PRODUCT_CODE, ACCUMULATION_PRODUCT_CODE] as const)
      store.commitQuote(prices(), 'scheduled', at(1), product)
    expect(timeline().gaps).toEqual([{ from: at(0), to: at(1) }])
    expect(timeline(PRODUCT_CODE).gaps).toEqual([])
  })
  it('历史使用采集当时的频率，频率改动与监控暂停另起连续区间', () => {
    store.updateSettings({ collectionIntervalMinutes: 60 }, at(0))
    store.commitQuote(prices(), 'scheduled', at(0), ACCUMULATION_PRODUCT_CODE)
    store.commitQuote(prices(), 'scheduled', at(60), ACCUMULATION_PRODUCT_CODE)
    store.updateSettings({ collectionIntervalMinutes: 1 }, at(60))
    store.commitQuote(prices(), 'scheduled', at(61), ACCUMULATION_PRODUCT_CODE)
    store.updateSettings({ monitoringEnabled: false }, at(61))
    store.updateSettings({ monitoringEnabled: true }, at(61.5))
    store.commitQuote(prices(), 'scheduled', at(62), ACCUMULATION_PRODUCT_CODE)
    expect(timeline().gaps).toEqual([
      { from: at(60), to: at(61) },
      { from: at(61), to: at(62) },
    ])
  })
  it('采样前识别空档，保留空档两端；正常采样跨度不能制造假空档', () => {
    let left: GoldQuote | undefined
    let right: GoldQuote | undefined
    for (let index = 0; index < 2000; index++) {
      const minute = index + (index >= 1500 ? 2880 : 0)
      if (index === 705)
        store.markCollectionFailure('模拟采集失败', at(minute - 0.5), ACCUMULATION_PRODUCT_CODE)
      const quote = store.commitQuote(
        prices(90000 + index),
        'scheduled',
        at(minute),
        ACCUMULATION_PRODUCT_CODE,
      )
      if (index === 704) left = quote
      if (index === 705) right = quote
    }
    const result = timeline()
    expect(result.history.total).toBe(2000)
    expect(result.history.rows.length).toBeLessThan(2000)
    expect(result.history.rows).toContainEqual(left)
    expect(result.history.rows).toContainEqual(right)
    expect(result.gaps).toEqual([
      { from: at(704), to: at(705) },
      { from: at(1499), to: at(4380) },
    ])
    expect(result.points.filter((point) => point.buyPriceCents === null)).toHaveLength(2)
    expect(store.exportQuotes(query)).toHaveLength(2000)
  })
  it('只看变价不会把被隐藏的正常同价样本误判为停采', () => {
    for (let minute = 0; minute < 10; minute++)
      store.commitQuote(
        prices(minute < 9 ? 90000 : 90001),
        'scheduled',
        at(minute),
        ACCUMULATION_PRODUCT_CODE,
      )
    const result = store.history({ ...query, onlyChanged: true })
    expect(result.rows).toHaveLength(2)
    expect(priceTimeline(result.rows, result.chart).gaps).toEqual([])
  })
})

describe('如意金压缩观察', () => {
  it('持续查价且同价只保留一条报价，连续观察九分钟仍正常连线', () => {
    for (let minute = 0; minute < 10; minute++) store.commitQuote(prices(), 'scheduled', at(minute))
    const result = timeline(PRODUCT_CODE)
    expect(result.history.total).toBe(1)
    expect(result.history.chart?.observations).toEqual([{ quoteId: 1, from: at(0), to: at(9) }])
    expect(result.gaps).toEqual([])
    expect(result.points.map((point) => point.timestamp)).toEqual([base, base + 9 * 60000])
  })
  it('重启后价格相同不增加报价，但保留停机空档及重启后的同价区间', () => {
    store.commitQuote(prices(), 'scheduled', at(0))
    store.commitQuote(prices(), 'scheduled', at(1))
    store.close()
    store = new Store(join(directory, 'chart.sqlite3'))
    store.commitQuote(prices(), 'scheduled', at(1440))
    store.commitQuote(prices(), 'scheduled', at(1441))
    const result = timeline(PRODUCT_CODE)
    expect(store.quoteCount()).toBe(1)
    expect(result.gaps).toEqual([{ from: at(1), to: at(1440) }])
    expect(result.history.chart?.observations).toEqual([
      { quoteId: 1, from: at(0), to: at(1) },
      { quoteId: 1, from: at(1440), to: at(1441) },
    ])
  })
  it('服务短时间重启仍另起区间，不因间隔在三分钟内而掩盖已知停采', () => {
    store.commitQuote(prices(), 'scheduled', at(0))
    store.commitQuote(prices(), 'scheduled', at(1))
    store.close()
    store = new Store(join(directory, 'chart.sqlite3'))
    store.commitQuote(prices(), 'scheduled', at(2))
    store.commitQuote(prices(), 'scheduled', at(3))
    expect(store.quoteCount()).toBe(1)
    expect(timeline(PRODUCT_CODE).gaps).toEqual([{ from: at(1), to: at(2) }])
  })
  it('有连续观察的旧起点可以裁切到筛选边界；空档不得被旧价格覆盖', () => {
    store.commitQuote(prices(), 'scheduled', at(0))
    store.commitQuote(prices(), 'scheduled', at(1))
    store.commitQuote(prices(), 'scheduled', at(1440))
    store.commitQuote(prices(), 'scheduled', at(1441))
    const history = store.history({
      ...query,
      product: PRODUCT_CODE,
      from: at(0.5),
      to: at(1440.5),
    })
    const result = priceTimeline(history.rows, history.chart, history.from, history.to)
    expect(result.points[0]?.timestamp).toBe(base + 0.5 * 60000)
    expect(result.points.at(-1)?.timestamp).toBe(base + 1440.5 * 60000)
    expect(result.gaps).toEqual([{ from: at(1), to: at(1440) }])
    expect(history.total).toBe(0)
    expect(
      store.exportQuotes({ ...query, product: PRODUCT_CODE, from: at(0.5), to: at(1440.5) }),
    ).toEqual([])
  })
  it('旧库只证明记录时刻，升级不把最后成功时间回填成整段持续观察', () => {
    store.close()
    const legacyPath = join(directory, 'legacy.sqlite3')
    const db = new Database(legacyPath)
    for (const migration of migrations.filter((item) => item.version <= 2)) db.exec(migration.sql)
    db.pragma('user_version = 2')
    db.prepare(
      'INSERT INTO gold_quotes(product,buy_price_cents,redeem_price_cents,collected_at,source) VALUES(?,?,?,?,?)',
    ).run(PRODUCT_CODE, 90000, 88000, at(0), 'scheduled')
    db.prepare('UPDATE scheduler_state SET last_success_at=? WHERE product=?').run(
      at(480),
      PRODUCT_CODE,
    )
    db.close()
    store = new Store(legacyPath)
    store.commitQuote(prices(), 'scheduled', at(481))
    expect(store.quoteCount()).toBe(1)
    const result = timeline(PRODUCT_CODE)
    expect(result.history.chart?.observations).toEqual([
      { quoteId: 1, from: at(0), to: at(0) },
      { quoteId: 1, from: at(481), to: at(481) },
    ])
    expect(result.gaps).toEqual([{ from: at(0), to: at(481) }])
  })
  it('精确结束时间不包含随后才恢复的观察点，不把它放入空白范围', () => {
    store.commitQuote(prices(), 'scheduled', at(0))
    store.commitQuote(prices(), 'scheduled', at(100))
    const result = store.history({ ...query, product: PRODUCT_CODE, from: at(90), to: at(100) })
    expect(result.rows).toEqual([])
    expect(result.chart?.observations).toEqual([])
  })
  it('旧报价的确认观察延续到保留日期之后时，清理不会连同后续观察一起删除', () => {
    store.updateSettings({ collectionIntervalMinutes: 60 }, at(0))
    for (let hour = 0; hour <= 13; hour++) store.commitQuote(prices(), 'scheduled', at(hour * 60))
    store.commitQuote(prices(90100), 'scheduled', at(840))
    const preview = store.previewCleanup({
      product: PRODUCT_CODE,
      before: '2026-10-10',
      includeCompletedNotifications: false,
    })
    expect(preview).toMatchObject({ quoteCount: 0, protectedQuoteCount: 1 })
  })
})
