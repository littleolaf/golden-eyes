/** 檔案功能：測試新保留策略、日歸檔、備份、遷移回滾及提醒脫鉤；僅操作獨立臨時庫與固定時鐘，不讀真實資料、不連銀行或 SMTP。相關檔案：Store、MarketArchive、Application。 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { mkdtempSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { Store } from '../server/database/store'
import { MarketArchive } from '../server/database/market-archive'
import { intradayPoints } from '../shared/market'
import { migrations } from '../server/database/migrations'
import { Application } from '../server/services/application'
import { historyCsv } from '../server/utils/history'
import { marketChartSchema, cleanupSchema } from '../shared/schemas'
import {
  PRODUCT_CODE,
  ACCUMULATION_PRODUCT_CODE,
  type CollectedQuote,
  type HistoryQuery,
  type ProductCode,
  type NotificationStatus,
} from '../shared/types'

let directory: string
let store: Store
let clock: string
const at = (day: string, time = '09:00:00') => new Date(`${day}T${time}+08:00`).toISOString()
const list: HistoryQuery = {
  product: PRODUCT_CODE,
  page: 1,
  pageSize: 30,
  onlyChanged: false,
  view: 'list',
  format: 'json',
}
const query = (product: ProductCode = PRODUCT_CODE, mode: 'daily' | 'intraday' = 'daily') => ({
  product,
  mode,
  range: 'fiveYears' as const,
})
/** 讓資料庫時鐘跟隨每次查價；所有價格皆為整數分。 */
function add(
  value: number,
  when: string,
  product: ProductCode = PRODUCT_CODE,
  extra: Partial<CollectedQuote> = {},
) {
  clock = when
  return store.commitQuote(
    { buyPriceCents: value, redeemPriceCents: value - 2000, ...extra },
    'scheduled',
    clock,
    product,
  )
}
/** 建立第三版 WAL 庫，刻意保留連線以證明備份包含未 checkpoint 的已提交資料。 */
function legacy(path: string, broken = false) {
  const db = new Database(path)
  db.pragma('journal_mode = WAL')
  for (const migration of migrations.filter((item) => item.version <= 3)) db.exec(migration.sql)
  db.pragma('user_version = 3')
  db.prepare(
    'INSERT INTO gold_quotes(product,buy_price_cents,redeem_price_cents,collected_at,source,observation_spans) VALUES(?,?,?,?,?,?)',
  ).run(
    PRODUCT_CODE,
    90000,
    88000,
    at('2026-10-27'),
    'scheduled',
    broken
      ? 'bad json'
      : JSON.stringify([{ from: at('2026-10-27'), to: at('2026-10-28', '09:15:00') }]),
  )
  for (const day of ['2026-10-26', '2026-10-27', '2026-10-29'])
    for (const time of ['09:30:00', '15:00:00'])
      db.prepare(
        'INSERT INTO gold_quotes(product,buy_price_cents,redeem_price_cents,regular_price_cents,high_price_cents,low_price_cents,collected_at,source) VALUES(?,?,?,?,?,?,?,?)',
      ).run(
        ACCUMULATION_PRODUCT_CODE,
        time === '09:30:00' ? 89000 : 90000,
        87000,
        89100,
        91000,
        88000,
        at(day, time),
        'scheduled',
      )
  db.prepare(
    "INSERT INTO alert_rules(name,price_type,condition,enabled,created_at,updated_at,product) VALUES('原提醒','buy','lte',1,?,?,?)",
  ).run(clock, clock, ACCUMULATION_PRODUCT_CODE)
  db.prepare(
    "INSERT INTO alert_events(rule_id,quote_id,rule_name,price_type,condition_label,previous_price_cents,price_cents,collected_at,created_at,status,product) VALUES(1,2,'原提醒','buy','条件',90000,89000,?,?,'not_configured',?)",
  ).run(at('2026-10-26'), at('2026-10-26'), ACCUMULATION_PRODUCT_CODE)
  db.prepare('INSERT INTO app_settings(id,value) VALUES(1,?)').run(
    JSON.stringify({ collectionIntervalMinutes: 7 }),
  )
  return db
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'golden-eyes-market-'))
  clock = at('2026-10-29', '17:00:00')
  store = new Store(join(directory, 'current.sqlite3'), () => clock)
})
afterEach(() => {
  store.close()
  rmSync(directory, { recursive: true, force: true })
})

describe('报价保留与日归档', () => {
  it('如意金只保留最近10次变价，双价格都比较，价格返回旧值仍计为变价', () => {
    const first = add(90000, at('2026-10-29'))
    expect(add(90000, at('2026-10-29', '09:01:00')).id).toBe(first.id)
    add(90000, at('2026-10-29', '09:02:00'), PRODUCT_CODE, { redeemPriceCents: 88001 })
    add(90000, at('2026-10-29', '09:03:00'))
    expect(store.quoteCount()).toBe(3)
    for (let index = 1; index <= 15; index++)
      add(90000 + index, at('2026-10-29', `10:${String(index).padStart(2, '0')}:00`))
    expect(store.history(list).total).toBe(10)
    expect(store.history(list).rows[0]?.buyPriceCents).toBe(90015)
    expect(store.history(list).rows.at(-1)?.buyPriceCents).toBe(90006)
    expect(store.marketChart(query()).rows[0]).toMatchObject({
      buyPriceCents: 90000,
      collectedAt: at('2026-10-29'),
    })
    expect(store.exportQuotes(list)).toHaveLength(10)
  })
  it('存量连续同价只留最早入队记录，重启或继续同价查询均不重复入队', () => {
    const first = add(88376, at('2026-10-29', '09:25:01'), PRODUCT_CODE, {
      redeemPriceCents: 86332,
    })
    const connection = new Database(join(directory, 'current.sqlite3'))
    for (const time of ['17:09:59', '17:12:04'])
      connection
        .prepare(
          'INSERT INTO gold_quotes(product,buy_price_cents,redeem_price_cents,collected_at,source) VALUES(?,?,?,?,?)',
        )
        .run(PRODUCT_CODE, 88376, 86332, at('2026-10-29', time), 'scheduled')
    connection.close()
    clock = at('2026-10-29', '17:15:00')
    store.maintainHistory(clock)
    expect(store.history(list).rows).toHaveLength(1)
    expect(store.history(list).rows[0]).toMatchObject({
      id: first.id,
      collectedAt: at('2026-10-29', '09:25:01'),
    })
    expect(add(88376, clock, PRODUCT_CODE, { redeemPriceCents: 86332 }).id).toBe(first.id)
    expect(store.quoteCount()).toBe(1)
    expect(store.getMonitor().lastSuccessAt).toBe(clock)
  })
  it('如意金跨日同价仍保存每日首价；09:00前不归档，漏采保留真实时间', () => {
    add(90000, at('2026-10-28', '08:59:00'))
    add(90000, at('2026-10-28', '09:25:00'))
    add(90100, at('2026-10-28', '12:00:00'))
    add(90100, at('2026-10-29', '14:03:00'))
    expect(store.quoteCount()).toBe(2)
    expect(
      store.marketChart(query()).rows.map((row) => [row.collectedAt, row.buyPriceCents]),
    ).toEqual([
      [at('2026-10-28', '09:25:00'), 90000],
      [at('2026-10-29', '14:03:00'), 90100],
    ])
  })
  it('积存金同价查询完整保留，隔日自动删明细但保留三种日K和最新快照', () => {
    for (const time of ['09:00:00', '09:01:00', '09:02:00'])
      add(90000, at('2026-10-28', time), ACCUMULATION_PRODUCT_CODE, { regularPriceCents: 90100 })
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(3)
    const latest = store.latestQuote(ACCUMULATION_PRODUCT_CODE)
    clock = at('2026-10-29', '00:00:00')
    store.maintainHistory(clock)
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(0)
    expect(store.latestQuote(ACCUMULATION_PRODUCT_CODE)).toEqual(latest)
    expect(store.marketChart(query(ACCUMULATION_PRODUCT_CODE)).bars).toHaveLength(3)
    expect(store.history({ ...list, product: ACCUMULATION_PRODUCT_CODE }).rows).toEqual([])
    add(91000, at('2026-10-29'), ACCUMULATION_PRODUCT_CODE)
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(1)
    expect(store.marketChart(query(ACCUMULATION_PRODUCT_CODE)).bars).toHaveLength(5)
  })
  it('监控暂停时跨日tick和重新打开数据库也收缩明细', async () => {
    add(90000, at('2026-10-28'), ACCUMULATION_PRODUCT_CODE)
    store.updateSettings({ monitoringEnabled: false }, clock)
    store.close()
    const app = new Application({
      databasePath: join(directory, 'current.sqlite3'),
      automaticCollection: false,
      now: () => new Date(clock),
      mailer: { send: async () => {}, close: () => {} },
    })
    try {
      clock = at('2026-10-29', '00:01:00')
      await app.tick()
      expect(app.store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(0)
      expect(app.store.marketChart(query(ACCUMULATION_PRODUCT_CODE)).bars).toHaveLength(2)
    } finally {
      await app.close()
      store = new Store(join(directory, 'current.sqlite3'), () => clock)
    }
    expect(store.latestQuote(ACCUMULATION_PRODUCT_CODE)?.buyPriceCents).toBe(90000)
  })
  it('三种OHLC独立，主动高低价结合银行范围，定投价缺失不借值', () => {
    add(90000, at('2026-10-29'), ACCUMULATION_PRODUCT_CODE, {
      regularPriceCents: 90500,
      highPriceCents: 92000,
      lowPriceCents: 87000,
    })
    add(91000, at('2026-10-29', '12:00:00'), ACCUMULATION_PRODUCT_CODE, { redeemPriceCents: 89500 })
    const bars = store.marketChart(query(ACCUMULATION_PRODUCT_CODE)).bars
    expect(bars.find((bar) => bar.priceType === 'buy')).toMatchObject({
      openCents: 90000,
      closeCents: 91000,
      highCents: 92000,
      lowCents: 87000,
      sampleCount: 2,
      highLowSource: 'bank',
    })
    expect(bars.find((bar) => bar.priceType === 'redeem')).toMatchObject({
      openCents: 88000,
      closeCents: 89500,
      highCents: 89500,
      lowCents: 88000,
      highLowSource: 'sample',
    })
    expect(bars.find((bar) => bar.priceType === 'regular')).toMatchObject({
      openCents: 90500,
      closeCents: 90500,
      sampleCount: 1,
    })
  })
  it('旧行情日期与盘前报价只进入当日查询，不写入当天K线或分时', () => {
    add(90000, at('2026-10-29', '08:59:00'), ACCUMULATION_PRODUCT_CODE)
    add(91000, at('2026-10-29'), ACCUMULATION_PRODUCT_CODE, {
      activeDate: '2026-10-28',
      regularDate: '2026-10-29',
      regularPriceCents: 90500,
    })
    expect(store.history({ ...list, product: ACCUMULATION_PRODUCT_CODE }).total).toBe(2)
    const data = store.marketChart(query(ACCUMULATION_PRODUCT_CODE, 'intraday'))
    expect(data.rows).toHaveLength(1)
    expect(intradayPoints(data.rows, 'buy', data.chart.gaps, data.day)[0]?.[1]).toBeNull()
    expect(intradayPoints(data.rows, 'regular', data.chart.gaps, data.day)[0]?.[1]).toBe(905)
    expect(data.bars).toHaveLength(1)
    expect(data.bars[0]?.priceType).toBe('regular')
  })
  it('分时保留短时已知失败和长间隔断点，日K不附带分钟空档', () => {
    add(90000, at('2026-10-29'), ACCUMULATION_PRODUCT_CODE)
    store.markCollectionFailure('暂时失败', at('2026-10-29', '09:00:30'), ACCUMULATION_PRODUCT_CODE)
    add(90100, at('2026-10-29', '09:01:00'), ACCUMULATION_PRODUCT_CODE)
    add(90200, at('2026-10-29', '12:00:00'), ACCUMULATION_PRODUCT_CODE)
    expect(store.marketChart(query(ACCUMULATION_PRODUCT_CODE, 'intraday')).chart.gaps).toHaveLength(
      2,
    )
    expect(store.marketChart(query(ACCUMULATION_PRODUCT_CODE)).chart.gaps).toEqual([])
    expect(store.marketChart(query(ACCUMULATION_PRODUCT_CODE)).bars[0]?.sampleCount).toBe(3)
  })
  it('旧view=chart转接每日首价或当日分时，CSV列名跟随产品', () => {
    add(90000, at('2026-10-29'))
    add(90100, at('2026-10-29', '12:00:00'))
    expect(store.history({ ...list, view: 'chart' }).rows).toHaveLength(1)
    add(90000, at('2026-10-29'), ACCUMULATION_PRODUCT_CODE)
    add(90000, at('2026-10-29', '09:01:00'), ACCUMULATION_PRODUCT_CODE)
    expect(
      store.history({ ...list, product: ACCUMULATION_PRODUCT_CODE, view: 'chart' }).rows,
    ).toHaveLength(2)
    const csv = historyCsv(
      store.exportQuotes({ ...list, product: ACCUMULATION_PRODUCT_CODE }),
      ACCUMULATION_PRODUCT_CODE,
    )
    expect(csv).toContain('主动积存价（元/克）')
    expect(csv).toContain('定投价（元/克）')
    expect(csv).not.toContain('价差')
  })
})

describe('提醒、清理和迁移', () => {
  it.each<NotificationStatus>(['pending', 'sending', 'failed', 'uncertain', 'not_configured'])(
    '收缩关联报价后保留%s提醒快照',
    (status) => {
      add(90500, at('2026-10-28'))
      store.saveRule(
        {
          product: PRODUCT_CODE,
          name: '低价提醒',
          priceType: 'buy',
          condition: 'lte',
          enabled: true,
          thresholdCents: 90000,
        },
        clock,
      )
      add(89900, at('2026-10-28', '09:01:00'))
      const original = store.notifications().rows[0]!
      const connection = new Database(join(directory, 'current.sqlite3'))
      connection.prepare('UPDATE alert_events SET status=? WHERE id=?').run(status, original.id)
      connection.close()
      for (let index = 1; index <= 11; index++)
        add(89900 - index, at('2026-10-29', `09:${String(index).padStart(2, '0')}:00`))
      expect(store.getEvent(original.id)).toMatchObject({
        quoteId: null,
        priceCents: 89900,
        previousPriceCents: 90500,
        status,
      })
      expect(store.quoteCount()).toBe(10)
      expect(store.marketChart(query()).rows).toHaveLength(2)
    },
  )
  it('明细清理保留日归档、最新快照与可补寄提醒，预览变化仍拒绝删除', () => {
    add(90500, at('2026-10-28'))
    store.saveRule(
      {
        product: PRODUCT_CODE,
        name: '低价提醒',
        priceType: 'buy',
        condition: 'lte',
        enabled: true,
        thresholdCents: 90000,
      },
      clock,
    )
    add(89900, at('2026-10-28', '09:01:00'))
    clock = at('2026-10-29')
    const filter = {
      product: 'all' as const,
      before: '2026-10-29',
      includeCompletedNotifications: false,
    }
    const preview = store.previewCleanup(filter)
    expect(preview.quoteCount).toBe(2)
    expect(() =>
      store.cleanupHistory({
        ...filter,
        confirmed: true,
        expectedQuoteCount: 1,
        expectedNotificationCount: 0,
      }),
    ).toThrow('数据已变化')
    const latest = store.latestQuote()
    store.cleanupHistory({
      ...filter,
      confirmed: true,
      expectedQuoteCount: 2,
      expectedNotificationCount: 0,
    })
    expect(store.quoteCount()).toBe(0)
    expect(store.latestQuote()).toEqual(latest)
    expect(store.marketChart(query()).rows).toHaveLength(1)
    const event = store.notifications().rows[0]!
    expect(event).toMatchObject({ quoteId: null, status: 'not_configured', priceCents: 89900 })
    store.updateSettings(
      {
        smtpHost: 'mail.example.com',
        fromAddress: 'from@example.com',
        recipientAddress: 'to@example.com',
      },
      clock,
    )
    store.retryMail(event.id)
    expect(store.claimMail(clock)).toMatchObject([
      { id: event.id, quoteId: null, status: 'sending' },
    ])
  })
  it('第三版WAL迁移前备份；全量日归档后只留当日明细，提醒与设置保留', () => {
    const path = join(directory, 'legacy.sqlite3')
    const old = legacy(path)
    let upgraded: Store | undefined
    try {
      upgraded = new Store(path, () => clock)
      expect(upgraded.migrationBackupPath).toBeTruthy()
      const backup = new Database(upgraded.migrationBackupPath!, { readonly: true })
      expect(backup.pragma('user_version', { simple: true })).toBe(3)
      expect(backup.prepare('SELECT COUNT(*) AS count FROM gold_quotes').get()).toEqual({
        count: 7,
      })
      backup.close()
      expect(upgraded.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(2)
      expect(upgraded.marketChart(query()).rows.map((row) => row.collectedAt)).toEqual([
        at('2026-10-27'),
        at('2026-10-28', '09:15:00'),
      ])
      const bars = upgraded.marketChart(query(ACCUMULATION_PRODUCT_CODE)).bars
      expect(bars).toHaveLength(9)
      expect(bars.find((bar) => bar.day === '2026-10-26' && bar.priceType === 'buy')).toMatchObject(
        { openCents: 89000, closeCents: 90000, highCents: 91000, lowCents: 88000, sampleCount: 2 },
      )
      expect(upgraded.getEvent(1)).toMatchObject({ quoteId: null, status: 'not_configured' })
      expect(upgraded.getSettings().collectionIntervalMinutes).toBe(7)
      const check = new Database(path, { readonly: true })
      expect(check.pragma('user_version', { simple: true })).toBe(7)
      expect(check.pragma('foreign_key_check')).toEqual([])
      check.close()
    } finally {
      upgraded?.close()
      old.close()
    }
    const reopened = new Store(path, () => clock)
    expect(reopened.migrationBackupPath).toBeNull()
    expect(reopened.marketChart(query(ACCUMULATION_PRODUCT_CODE)).bars).toHaveLength(9)
    reopened.close()
  })
  it('回填失败整笔回滚，旧结构与原明细仍在，已生成一致性备份', () => {
    const path = join(directory, 'broken.sqlite3')
    const old = legacy(path, true)
    try {
      expect(() => new Store(path, () => clock)).toThrow()
      expect(old.pragma('user_version', { simple: true })).toBe(3)
      expect(old.prepare('SELECT COUNT(*) AS count FROM gold_quotes').get()).toEqual({ count: 7 })
      expect(
        old.prepare("SELECT name FROM sqlite_master WHERE name='accumulation_daily_bars'").get(),
      ).toBeUndefined()
      expect(readdirSync(join(directory, 'backups')).length).toBeGreaterThan(0)
    } finally {
      old.close()
    }
  })
  it('整理存储不改变快照、日归档或明细；统计区分归档日与明细', () => {
    add(90000, at('2026-10-29'))
    add(89000, at('2026-10-29'), ACCUMULATION_PRODUCT_CODE)
    const before = store.marketChart(query(ACCUMULATION_PRODUCT_CODE))
    const stats = store.compactStorage()
    expect(stats.archiveCount).toBe(2)
    expect(stats.quoteCount).toBe(2)
    expect(stats.totalBytes).toBe(stats.databaseBytes + stats.auxiliaryBytes)
    expect(store.marketChart(query(ACCUMULATION_PRODUCT_CODE))).toEqual(before)
  })
  it('接口拒绝非法产品、图表周期与未确认清理', () => {
    expect(marketChartSchema.safeParse({ product: 'unknown' }).success).toBe(false)
    expect(marketChartSchema.safeParse({ mode: 'week' }).success).toBe(false)
    expect(
      cleanupSchema.safeParse({ product: 'all', before: '2026-10-29', confirmed: false }).success,
    ).toBe(false)
  })
})

describe('归档封存与原子性', () => {
  it('仅结构升级而未回填时禁止收缩；重新启动先备份并重建完整归档', () => {
    const path = join(directory, 'interrupted.sqlite3')
    const db = legacy(path)
    db.exec(migrations.find((item) => item.version === 4)!.sql)
    db.pragma('user_version = 4')
    const archive = new MarketArchive(db)
    archive.archive({
      id: 2,
      product: ACCUMULATION_PRODUCT_CODE,
      buyPriceCents: 89000,
      redeemPriceCents: 87000,
      regularPriceCents: 89100,
      collectedAt: at('2026-10-26', '09:30:00'),
      source: 'scheduled',
    })
    archive.prune(clock)
    expect(db.prepare('SELECT COUNT(*) AS count FROM gold_quotes').get()).toEqual({ count: 7 })
    const repaired = new Store(path, () => clock)
    try {
      expect(repaired.migrationBackupPath).toBeTruthy()
      expect(repaired.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(2)
      expect(
        repaired
          .marketChart(query(ACCUMULATION_PRODUCT_CODE))
          .bars.find((bar) => bar.day === '2026-10-26' && bar.priceType === 'buy')?.sampleCount,
      ).toBe(2)
      expect(db.prepare('SELECT id FROM market_archive_state').all()).toEqual([{ id: 1 }])
    } finally {
      repaired.close()
      db.close()
    }
  })
  it('两千条以上旧记录分批回填，不在活动游标中写入或漏过同时间边界', () => {
    const path = join(directory, 'batches.sqlite3')
    const db = legacy(path)
    const insert = db.prepare(
      'INSERT INTO gold_quotes(product,buy_price_cents,redeem_price_cents,collected_at,source) VALUES(?,?,?,?,?)',
    )
    db.transaction(() => {
      for (let i = 0; i < 2001; i++)
        insert.run(
          ACCUMULATION_PRODUCT_CODE,
          90000 + i,
          88000 + i,
          at('2026-10-25', '09:00:00'),
          'scheduled',
        )
    })()
    const migrated = new Store(path, () => clock)
    try {
      expect(
        migrated
          .marketChart(query(ACCUMULATION_PRODUCT_CODE))
          .bars.find((bar) => bar.day === '2026-10-25' && bar.priceType === 'buy'),
      ).toMatchObject({
        sampleCount: 2001,
        openCents: 90000,
        closeCents: 92000,
        highCents: 92000,
        lowCents: 90000,
      })
    } finally {
      migrated.close()
      db.close()
    }
  })
  it('提醒写入失败时快照、日K、明细与成功时间一起回滚', () => {
    add(90500, at('2026-10-29'), ACCUMULATION_PRODUCT_CODE)
    store.saveRule(
      {
        product: ACCUMULATION_PRODUCT_CODE,
        name: '低价提醒',
        priceType: 'buy',
        condition: 'lte',
        thresholdCents: 90000,
        enabled: true,
      },
      clock,
    )
    const db = new Database(join(directory, 'current.sqlite3'))
    db.exec(
      "CREATE TRIGGER reject_event BEFORE INSERT ON alert_events BEGIN SELECT RAISE(ABORT, 'test rollback'); END",
    )
    db.close()
    const before = store.marketChart(query(ACCUMULATION_PRODUCT_CODE))
    expect(() => add(89900, at('2026-10-29', '09:01:00'), ACCUMULATION_PRODUCT_CODE)).toThrow(
      'test rollback',
    )
    expect(store.marketChart(query(ACCUMULATION_PRODUCT_CODE))).toEqual(before)
    expect(store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(1)
    expect(store.notifications().total).toBe(0)
  })
})
