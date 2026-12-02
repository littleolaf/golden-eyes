/** 檔案功能：驗證雙產品隔離、失敗互不影響與舊庫增量遷移至第六版；僅用臨時資料庫、固定時鐘及注入報價，保留提醒和設定。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { Application } from '../server/services/application'
import { CollectorError } from '../server/services/errors'
import { migrations } from '../server/database/migrations'
import { alertMessage } from '../server/services/mailer'
import {
  PRODUCT_CODE,
  ACCUMULATION_PRODUCT_CODE,
  type ProductCode,
  type HistoryQuery,
  type RuleInput,
} from '../shared/types'

let directory: string
let app: Application | undefined
const now = '2026-10-08T09:31:06.000Z'
const prices = (buy: number) => ({ buyPriceCents: buy, redeemPriceCents: buy - 2000 })
const history: HistoryQuery = {
  product: PRODUCT_CODE,
  page: 1,
  pageSize: 50,
  onlyChanged: false,
  view: 'list',
  format: 'json',
}
const rule: RuleInput = {
  product: PRODUCT_CODE,
  name: '低价提醒',
  priceType: 'buy',
  condition: 'lte',
  thresholdCents: 90000,
  enabled: true,
}
function create(options: ConstructorParameters<typeof Application>[0] = {}) {
  app = new Application({
    databasePath: join(directory, 'products.sqlite3'),
    automaticCollection: false,
    now: () => new Date(now),
    collector: async () => prices(90500),
    mailer: { send: vi.fn(async () => {}), close: () => {} },
    ...options,
  })
  return app
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'golden-eyes-products-'))
})
afterEach(async () => {
  await app?.close()
  app = undefined
  rmSync(directory, { recursive: true, force: true })
})

describe('两种黄金产品', () => {
  it('最新报价、规则起点、通知和变价历史只读取对应产品', () => {
    const service = create()
    service.store.commitQuote(prices(90500), 'manual', now, PRODUCT_CODE)
    service.store.commitQuote(
      { ...prices(89047), regularPriceCents: 89150 },
      'manual',
      now,
      ACCUMULATION_PRODUCT_CODE,
    )
    service.store.saveRule(rule, now)
    service.store.saveRule({ ...rule, product: ACCUMULATION_PRODUCT_CODE, name: '积存金提醒' }, now)
    service.store.commitQuote(prices(89900), 'manual', now, PRODUCT_CODE)
    expect(service.store.notifications(1, 30, ACCUMULATION_PRODUCT_CODE).total).toBe(0)
    service.store.commitQuote(
      { ...prices(89047), regularPriceCents: 89150 },
      'manual',
      now,
      ACCUMULATION_PRODUCT_CODE,
    )
    expect(
      service.store.history({ ...history, product: ACCUMULATION_PRODUCT_CODE, onlyChanged: true })
        .total,
    ).toBe(1)
    service.store.commitQuote(
      { ...prices(89040), regularPriceCents: 89150 },
      'manual',
      now,
      ACCUMULATION_PRODUCT_CODE,
    )
    const event = service.store.notifications(1, 30, ACCUMULATION_PRODUCT_CODE).rows[0]!
    expect(event).toMatchObject({
      product: ACCUMULATION_PRODUCT_CODE,
      previousPriceCents: 89047,
      priceCents: 89040,
    })
    const mail = alertMessage(event)
    expect(mail.subject).toBe('金价提醒小助手｜积存金')
    expect(mail.text.split('\n').slice(1)).toEqual([
      '产品：积存金',
      '主动积存价：890.40 元/克',
      '赎回价：870.40 元/克',
    ])
    expect(service.overview(PRODUCT_CODE).quote?.buyPriceCents).toBe(89900)
    expect(service.overview(ACCUMULATION_PRODUCT_CODE).quote?.buyPriceCents).toBe(89040)
    expect(service.store.listRules(PRODUCT_CODE)).toHaveLength(1)
    expect(service.store.history(history).total).toBe(2)
  })
  it('新数据库默认一分钟，后台同时采集两种产品，单个失败保留该产品旧报价', async () => {
    const collector = vi.fn(async (product: ProductCode) => {
      if (product === PRODUCT_CODE) throw new CollectorError('如意金积存请求超时，请稍后再试。')
      return { ...prices(89047), regularPriceCents: 89150 }
    })
    const service = create({ collector, automaticCollection: true })
    service.store.commitQuote(prices(90500), 'manual', '2026-10-08T09:29:06.000Z', PRODUCT_CODE)
    expect(service.store.getSettings().collectionIntervalMinutes).toBe(1)
    await service.tick()
    expect(collector).toHaveBeenCalledTimes(2)
    expect(service.overview(PRODUCT_CODE).quote?.buyPriceCents).toBe(90500)
    expect(service.overview(PRODUCT_CODE).monitor.lastError).toContain('请求超时')
    expect(service.overview(ACCUMULATION_PRODUCT_CODE).monitor.lastError).toBeNull()
    expect(service.store.quoteCount(ACCUMULATION_PRODUCT_CODE)).toBe(1)
    expect(service.store.getMonitor(ACCUMULATION_PRODUCT_CODE).nextRunAt).toBe(
      '2026-10-08T09:32:06.000Z',
    )
  })
  it('更换规则产品时重建起点并取消旧产品等待邮件', () => {
    const service = create()
    service.store.updateSettings(
      {
        smtpHost: 'mail.example.com',
        fromAddress: 'sender@example.com',
        recipientAddress: 'reader@example.com',
      },
      now,
    )
    service.store.commitQuote(prices(90500), 'manual', now, PRODUCT_CODE)
    service.store.commitQuote(prices(89047), 'manual', now, ACCUMULATION_PRODUCT_CODE)
    const saved = service.store.saveRule(rule, now)
    service.store.commitQuote(prices(89900), 'manual', now, PRODUCT_CODE)
    service.store.saveRule({ ...rule, product: ACCUMULATION_PRODUCT_CODE }, now, saved.id)
    expect(service.store.notifications(1, 30, PRODUCT_CODE).rows[0]?.status).toBe('cancelled')
    service.store.commitQuote(prices(89047), 'manual', now, ACCUMULATION_PRODUCT_CODE)
    expect(service.store.notifications(1, 30, ACCUMULATION_PRODUCT_CODE).total).toBe(0)
    service.store.commitQuote(prices(89040), 'manual', now, ACCUMULATION_PRODUCT_CODE)
    expect(
      service.store.notifications(1, 30, ACCUMULATION_PRODUCT_CODE).rows[0]?.previousPriceCents,
    ).toBe(89047)
  })
  it('从第一版迁移时保留如意金历史、规则、通知、设置和调度，不重建用户数据库', () => {
    const db = new Database(join(directory, 'products.sqlite3'))
    db.exec(migrations[0]!.sql)
    db.pragma('user_version = 1')
    db.prepare(
      'INSERT INTO gold_quotes(product,buy_price_cents,redeem_price_cents,collected_at,source) VALUES(?,?,?,?,?)',
    ).run(PRODUCT_CODE, 90919, 88867, now, 'manual')
    db.prepare(
      "INSERT INTO alert_rules(name,price_type,condition,threshold_cents,enabled,baseline_price_cents,created_at,updated_at) VALUES('原提醒','buy','lte',90000,1,90919,?,?)",
    ).run(now, now)
    db.prepare(
      "INSERT INTO alert_events(rule_id,quote_id,rule_name,price_type,condition_label,previous_price_cents,price_cents,collected_at,created_at,status) VALUES(1,1,'原提醒','buy','不高于 900.00 元/克',91000,90919,?,?,'not_configured')",
    ).run(now, now)
    db.prepare('INSERT INTO app_settings(id,value) VALUES(1,?)').run(
      JSON.stringify({ collectionIntervalMinutes: 37 }),
    )
    db.prepare('UPDATE scheduler_state SET next_run_at=?,last_success_at=? WHERE id=1').run(
      '2026-10-08T10:08:06.000Z',
      now,
    )
    db.close()
    const service = create()
    expect(service.store.latestQuote(PRODUCT_CODE)).toMatchObject({ id: 1, buyPriceCents: 90919 })
    expect(service.store.getRule(1)).toMatchObject({ product: PRODUCT_CODE, name: '原提醒' })
    expect(service.store.getEvent(1)).toMatchObject({
      product: PRODUCT_CODE,
      status: 'not_configured',
    })
    expect(service.store.getSettings().collectionIntervalMinutes).toBe(37)
    expect(service.store.getMonitor(PRODUCT_CODE).nextRunAt).toBe('2026-10-08T10:08:06.000Z')
    expect(service.store.latestQuote(ACCUMULATION_PRODUCT_CODE)).toBeNull()
    const upgraded = new Database(join(directory, 'products.sqlite3'), { readonly: true })
    expect(upgraded.pragma('user_version', { simple: true })).toBe(7)
    expect(
      upgraded
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%'")
        .all(),
    ).toHaveLength(9)
    upgraded.close()
  })
})
