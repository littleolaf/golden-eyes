/** 文件功能：验证变价存储、已确认观察区间、日期清理和空间整理；只使用临时数据库，不访问真实数据或外部服务。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { Store } from '../server/database/store'
import { historyCsv, normalizeHistory } from '../server/utils/history'
import { historyRange, dayBoundary, validCalendarDay } from '../shared/dates'
import { cleanupSchema, cleanupPreviewSchema } from '../shared/schemas'
import {
  PRODUCT_CODE,
  ACCUMULATION_PRODUCT_CODE,
  type HistoryQuery,
  type HistoryCleanupFilter,
  type NotificationStatus,
  type RuleInput,
} from '../shared/types'

let directory: string
let store: Store
const first = '2026-10-01T00:00:00.000Z'
const prices = (buy: number, redeem = 88000) => ({ buyPriceCents: buy, redeemPriceCents: redeem })
const rule: RuleInput = {
  product: PRODUCT_CODE,
  name: '低价提醒',
  priceType: 'buy',
  condition: 'lte',
  thresholdCents: 90000,
  enabled: true,
}
const history: HistoryQuery = {
  product: PRODUCT_CODE,
  page: 1,
  pageSize: 50,
  onlyChanged: false,
  view: 'list',
  format: 'json',
}
const filter: HistoryCleanupFilter = {
  product: 'all',
  before: '2026-10-08',
  includeCompletedNotifications: false,
}
function configureMail() {
  store.updateSettings(
    {
      smtpHost: 'mail.example.com',
      fromAddress: 'sender@example.com',
      recipientAddress: 'reader@example.com',
    },
    first,
  )
}
/** 模拟用户确认已经展示的条数，后端仍须在删除事务内重新核对。 */
function confirmedCleanup(input = filter) {
  const preview = store.previewCleanup(input)
  return store.cleanupHistory({
    ...input,
    confirmed: true,
    expectedQuoteCount: preview.quoteCount,
    expectedNotificationCount: preview.notificationCount,
  })
}
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date('2026-10-09T00:00:00.000Z'))
  directory = mkdtempSync(join(tmpdir(), 'golden-eyes-storage-'))
  store = new Store(join(directory, 'storage.sqlite3'))
})
afterEach(() => {
  store.close()
  vi.useRealTimers()
  rmSync(directory, { recursive: true, force: true })
})

describe('产品存储策略', () => {
  it('如意金同价沿用记录，仍更新成功时间与调度，赎回价变化也新增记录', () => {
    const quote = store.commitQuote(prices(90500), 'scheduled', first)
    store.saveRule(rule, first)
    const next = '2026-10-01T00:01:00.000Z'
    expect(store.commitQuote(prices(90500), 'manual', next)).toEqual(quote)
    expect(store.quoteCount()).toBe(1)
    expect(store.getMonitor()).toMatchObject({
      lastSuccessAt: next,
      nextRunAt: '2026-10-01T00:02:00.000Z',
    })
    expect(store.notifications().total).toBe(0)
    store.commitQuote(prices(90500, 88001), 'scheduled', '2026-10-01T00:02:00.000Z')
    expect(store.quoteCount()).toBe(2)
    store.close()
    store = new Store(join(directory, 'storage.sqlite3'))
    store.commitQuote(prices(90500, 88001), 'manual', '2026-10-01T00:03:00.000Z')
    expect(store.quoteCount()).toBe(2)
  })
  it('积存金每次采集均保存，表格导出包含定期价而没有价差列', () => {
    for (let index = 0; index < 3; index++)
      store.commitQuote(
        { ...prices(89047, 89047), regularPriceCents: 89150 },
        'scheduled',
        `2026-10-01T00:0${index}:00.000Z`,
        ACCUMULATION_PRODUCT_CODE,
      )
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(3)
    const rows = store.exportQuotes({ ...history, product: ACCUMULATION_PRODUCT_CODE })
    const csv = historyCsv(rows, ACCUMULATION_PRODUCT_CODE)
    expect(csv).toContain('定期积存价（元/克）')
    expect(csv).not.toContain('价差')
    expect(historyCsv([], ACCUMULATION_PRODUCT_CODE)).not.toContain('价差')
    expect(historyCsv([], PRODUCT_CODE)).toContain('价差（元/克）')
  })
  it('筛选范围内没有变价时，图表返回实际观察区间，表格不产生额外记录', () => {
    const quote = store.commitQuote(prices(90500), 'scheduled', first)
    const checked = '2026-10-08T12:00:00.000Z'
    store.commitQuote(prices(90500), 'scheduled', checked)
    const query = normalizeHistory({ ...history, from: '2026-10-07', to: '2026-10-08' })
    expect(store.history({ ...query, view: 'chart' })).toMatchObject({
      total: 0,
      rows: [quote],
      observedUntil: checked,
      chart: {
        observations: [{ quoteId: quote.id, from: checked, to: checked }],
      },
    })
    expect(store.history(query).rows).toEqual([])
    expect(
      store.history({
        ...normalizeHistory({ ...history, from: '2026-10-09', to: '2026-10-09' }),
        view: 'chart',
      }).rows,
    ).toEqual([])
  })
})

describe('日期清理', () => {
  it('只清理指定产品与北京时间边界之前的报价，保留当天和两种最新报价', () => {
    store.commitQuote(prices(90500), 'scheduled', first)
    store.commitQuote(prices(90600), 'scheduled', '2026-10-02T00:00:00.000Z')
    for (const time of [
      '2026-10-07T15:59:59.999Z',
      '2026-10-07T16:00:00.000Z',
      '2026-10-08T00:00:00.000Z',
    ])
      store.commitQuote(prices(89000), 'scheduled', time, ACCUMULATION_PRODUCT_CODE)
    const settings = store.getSettings()
    const monitor = store.getMonitor(ACCUMULATION_PRODUCT_CODE)
    const result = confirmedCleanup({ ...filter, product: ACCUMULATION_PRODUCT_CODE })
    expect(result.deletedQuoteCount).toBe(1)
    expect(store.quoteCount()).toBe(2)
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(2)
    expect(
      store.exportQuotes({ ...history, product: ACCUMULATION_PRODUCT_CODE })[0]?.collectedAt,
    ).toBe('2026-10-07T16:00:00.000Z')
    expect(store.getSettings()).toEqual(settings)
    expect(store.getMonitor(ACCUMULATION_PRODUCT_CODE)).toEqual(monitor)
  })
  it.each<NotificationStatus>(['pending', 'sending', 'failed', 'uncertain', 'not_configured'])(
    '保留 %s 提醒及关联报价，即使勾选已结束提醒清理',
    (status) => {
      if (status !== 'not_configured') configureMail()
      store.commitQuote(prices(90500), 'scheduled', first)
      store.saveRule(rule, first)
      store.commitQuote(prices(89900), 'scheduled', '2026-10-02T00:00:00.000Z')
      const event = store.notifications().rows[0]!
      if (['sending', 'failed', 'uncertain'].includes(status))
        store.claimMail('2026-10-02T00:00:00.000Z')
      if (status === 'failed' || status === 'uncertain')
        store.markMailFailure(event.id, '模拟失败', status === 'uncertain', null)
      store.commitQuote(prices(90100), 'scheduled', '2026-10-03T00:00:00.000Z')
      const rules = store.listRules()
      const monitor = store.getMonitor()
      const preview = store.previewCleanup({ ...filter, includeCompletedNotifications: true })
      expect(preview).toMatchObject({ quoteCount: 1, notificationCount: 0, protectedQuoteCount: 2 })
      confirmedCleanup({ ...filter, includeCompletedNotifications: true })
      expect(store.getEvent(event.id)?.status).toBe(status)
      expect(store.quoteCount()).toBe(2)
      expect(store.listRules()).toEqual(rules)
      expect(store.getMonitor()).toEqual(monitor)
      const db = new Database(join(directory, 'storage.sqlite3'), { readonly: true })
      expect(
        db
          .prepare('SELECT baseline_price_cents AS price FROM alert_rules WHERE id=?')
          .get(event.ruleId),
      ).toEqual({ price: 90100 })
      expect(db.pragma('foreign_key_check')).toEqual([])
      db.close()
    },
  )
  it('默认保留已发送与已取消记录；明确勾选后先删除提醒，再删除对应报价', () => {
    configureMail()
    for (const product of [PRODUCT_CODE, ACCUMULATION_PRODUCT_CODE] as const) {
      store.commitQuote(prices(90500), 'scheduled', first, product)
      const saved = store.saveRule({ ...rule, product }, first)
      store.commitQuote(prices(89900), 'scheduled', '2026-10-02T00:00:00.000Z', product)
      store.commitQuote(prices(90100), 'scheduled', '2026-10-03T00:00:00.000Z', product)
      if (product === PRODUCT_CODE) {
        const claimed = store.claimMail('2026-10-03T00:00:00.000Z')!
        store.markMailSent(claimed.id, '2026-10-03T00:00:00.000Z')
      } else store.deleteRule(saved.id, '2026-10-03T00:00:00.000Z')
    }
    expect(store.previewCleanup(filter)).toMatchObject({
      quoteCount: 2,
      notificationCount: 0,
      protectedQuoteCount: 4,
    })
    const result = confirmedCleanup({ ...filter, includeCompletedNotifications: true })
    expect(result).toMatchObject({ deletedQuoteCount: 4, deletedNotificationCount: 2 })
    expect(store.quoteCount(PRODUCT_CODE)).toBe(1)
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(1)
    expect(store.notifications().total).toBe(0)
    expect(store.listRules(PRODUCT_CODE)).toHaveLength(1)
  })
  it('数据变化导致预览条数不匹配时拒绝整笔清理', () => {
    for (let index = 0; index < 3; index++)
      store.commitQuote(prices(89000), 'scheduled', first, ACCUMULATION_PRODUCT_CODE)
    const preview = store.previewCleanup(filter)
    store.commitQuote(
      prices(89100),
      'scheduled',
      '2026-10-09T00:00:00.000Z',
      ACCUMULATION_PRODUCT_CODE,
    )
    expect(() =>
      store.cleanupHistory({
        ...filter,
        confirmed: true,
        expectedQuoteCount: preview.quoteCount,
        expectedNotificationCount: preview.notificationCount,
      }),
    ).toThrow('重新预览')
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(4)
  })
  it('拒绝未确认、非法日期、未来日期及不支持的产品', () => {
    expect(
      cleanupSchema.safeParse({
        ...filter,
        confirmed: false,
        expectedQuoteCount: 0,
        expectedNotificationCount: 0,
      }).success,
    ).toBe(false)
    for (const before of ['2026-02-30', '2026-10-10', '', '2026-10-08T00:00:00Z'])
      expect(cleanupPreviewSchema.safeParse({ ...filter, before }).success).toBe(false)
    expect(cleanupPreviewSchema.safeParse({ ...filter, product: '其他产品' }).success).toBe(false)
  })
  it('实际占用包含主文件与日志，整理收回空页且不改变剩余报价', () => {
    for (let index = 0; index < 1000; index++)
      store.commitQuote(prices(89000), 'scheduled', first, ACCUMULATION_PRODUCT_CODE)
    confirmedCleanup()
    const rows = store.exportQuotes({ ...history, product: ACCUMULATION_PRODUCT_CODE })
    const before = store.storageStats()
    expect(before.totalBytes).toBe(before.databaseBytes + before.auxiliaryBytes)
    expect(before.reusableBytes).toBeGreaterThan(0)
    expect(before.products.find((item) => item.product === ACCUMULATION_PRODUCT_CODE)?.count).toBe(
      1,
    )
    const after = store.compactStorage()
    expect(after.reusableBytes).toBe(0)
    expect(after.quoteCount).toBe(1)
    expect(store.exportQuotes({ ...history, product: ACCUMULATION_PRODUCT_CODE })).toEqual(rows)
  })
})

describe('日历快捷范围', () => {
  it('使用北京时间，按日历月年回退，正确处理月底和闰年', () => {
    expect(dayBoundary('2026-10-08')).toBe('2026-10-07T16:00:00.000Z')
    expect(validCalendarDay('2026-02-30')).toBe(false)
    expect(historyRange('week', new Date('2026-03-01T00:00:00Z'))).toEqual({
      from: '2026-02-23',
      to: '2026-03-01',
    })
    expect(historyRange('month', new Date('2026-03-31T00:00:00Z'))).toEqual({
      from: '2026-02-28',
      to: '2026-03-31',
    })
    for (const [preset, from] of [
      ['year', '2023-02-28'],
      ['threeYears', '2021-02-28'],
      ['fiveYears', '2019-02-28'],
    ] as const)
      expect(historyRange(preset, new Date('2024-02-29T00:00:00Z')).from).toBe(from)
    expect(historyRange('all', new Date('2026-10-08T16:00:00Z'))).toEqual({ to: '2026-10-09' })
  })
})
