/** 檔案功能：使用固定時鐘、暫存 SQLite 與模擬 SMTP 驗證提醒規則、同筆批次、多收件人、價格快照及舊庫升級。 */
import Database from 'better-sqlite3'
import nodemailer from 'nodemailer'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { migrations } from '../server/database/migrations'
import { Store } from '../server/database/store'
import { Application } from '../server/services/application'
import { MailError } from '../server/services/errors'
import { alertMessage, SmtpMailer, type MailService } from '../server/services/mailer'
import { settingsSchema } from '../shared/schemas'
import { ACCUMULATION_PRODUCT_CODE, PRODUCT_CODE, type PriceAlertInput } from '../shared/types'

let folder: string
let clock: number
let cleanups: (() => void | Promise<void>)[]
const stamp = () => new Date(clock).toISOString()
const baseAlert: PriceAlertInput = {
  mode: 'trailing',
  product: PRODUCT_CODE,
  priceType: 'buy',
  thresholdCents: 80000,
  enabled: true,
}
const smtp = {
  smtpHost: 'mail.example.com',
  fromAddress: 'sender@example.com',
  recipientAddress: 'reader@example.com',
}

/** 建立共用測試時間的本地資料連線；每次測試結束會關閉。 */
function openStore(path = ':memory:') {
  const store = new Store(path, stamp)
  cleanups.push(() => store.close())
  return store
}

/** 建立有模擬 SMTP 的 Application，測試只使用明確提交的報價。 */
function openApp(send: MailService['send'], onDisk = false) {
  const app = new Application({
    databasePath: onDisk ? join(folder, 'alerts.sqlite3') : ':memory:',
    automaticCollection: false,
    now: () => new Date(clock),
    mailer: { send, close: () => {} },
  })
  cleanups.push(() => app.close())
  return app
}

function quote(store: Store, buy: number, redeem = 79000) {
  clock += 60000
  return store.commitQuote({ buyPriceCents: buy, redeemPriceCents: redeem }, 'scheduled', stamp())
}

/** 建立兩條可在同一筆 799 元報價觸發的規則。 */
function pair(store: Store) {
  const tracking = store.createPriceAlert(baseAlert, stamp())
  const alarm = store.createPriceAlert({ ...baseAlert, mode: 'once' }, stamp())
  quote(store, 79900)
  return { tracking, alarm }
}

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), 'golden-eyes-alerts-test-'))
  clock = Date.parse('2026-12-01T02:00:00.000Z')
  cleanups = []
})
afterEach(async () => {
  for (const cleanup of cleanups.reverse()) await cleanup()
  rmSync(folder, { recursive: true, force: true })
})

describe('连续追踪与一次性提醒', () => {
  it('双向严格突破，回撤和同价不动基准，一次查询共用一个批次', () => {
    const store = openStore()
    const floor = store.createPriceAlert(baseAlert, stamp())
    const ceiling = store.createPriceAlert({ ...baseAlert, priceType: 'redeem' }, stamp())
    expect(() => store.createPriceAlert(baseAlert, stamp())).toThrow('编辑现有基准')
    quote(store, 80000, 80000)
    quote(store, 79900, 80100)
    quote(store, 79900, 80100)
    quote(store, 80200, 79800)
    quote(store, 79800, 80200)
    expect(store.getRule(floor.id)).toMatchObject({ referenceCents: 79800 })
    expect(store.getRule(ceiling.id)).toMatchObject({ referenceCents: 80200 })
    const records = store.notifications().rows
    expect(records.map((row) => [row.previousPriceCents, row.priceCents])).toEqual([
      [80100, 80200],
      [79900, 79800],
      [80000, 80100],
      [80000, 79900],
    ])
    expect(records[0]!.deliveryBatchId).toBe(records[1]!.deliveryBatchId)
    expect(records[0]!.deliveryBatchId).not.toBe(records[2]!.deliveryBatchId)
  })

  it('暂停、重启和恢复沿用基准；显式重设即使输入原始门槛也会更新基准', () => {
    const path = join(folder, 'store.sqlite3')
    const first = openStore(path)
    const rule = first.createPriceAlert(baseAlert, stamp())
    quote(first, 79900)
    first.updateRule(rule.id, { enabled: false }, stamp())
    quote(first, 79700)
    expect(first.getRule(rule.id)?.referenceCents).toBe(79900)
    first.close()
    cleanups.pop()
    const reopened = openStore(path)
    expect(reopened.getRule(rule.id)).toMatchObject({ enabled: false, referenceCents: 79900 })
    reopened.updateRule(rule.id, { enabled: true }, stamp())
    quote(reopened, 79950)
    expect(reopened.notifications().total).toBe(1)
    reopened.updateRule(rule.id, { thresholdCents: 80000 }, stamp())
    expect(reopened.getRule(rule.id)?.referenceCents).toBe(80000)
    expect(reopened.notifications().total).toBe(1)
    quote(reopened, 79950)
    expect(reopened.notifications().total).toBe(2)
  })

  it('下次同价达标，只响一次；再次启用后复用历史报价编号也能再次达标', () => {
    const store = openStore()
    const original = quote(store, 80000, 80500)
    const alarm = store.createPriceAlert({ ...baseAlert, mode: 'once' }, stamp())
    const redemption = store.createPriceAlert(
      {
        ...baseAlert,
        mode: 'once',
        priceType: 'redeem',
        thresholdCents: 80500,
      },
      stamp(),
    )
    expect(store.notifications().total).toBe(0)
    quote(store, 80000, 80500)
    expect(store.getRule(alarm.id)).toMatchObject({ completedAt: stamp(), enabled: true })
    expect(store.getRule(redemption.id)?.completedAt).toBe(stamp())
    quote(store, 80000, 80500)
    expect(store.notifications().total).toBe(2)
    store.updateRule(alarm.id, { rearm: true }, stamp())
    quote(store, 80000, 80500)
    const rows = store.notifications().rows
    expect(rows).toHaveLength(3)
    expect(rows.every((row) => row.quoteId === original.id)).toBe(true)
    expect(rows[0]!.deliveryBatchId).not.toBe(rows[1]!.deliveryBatchId)
  })

  it('积存金明确属于旧行情日的报价不会触发，也不会改动追踪基准', () => {
    const store = openStore()
    const rule = store.createPriceAlert(
      { ...baseAlert, product: ACCUMULATION_PRODUCT_CODE },
      stamp(),
    )
    const prices = { buyPriceCents: 79900, redeemPriceCents: 78000 }
    store.commitQuote(
      { ...prices, activeDate: '2026-11-30' },
      'manual',
      stamp(),
      ACCUMULATION_PRODUCT_CODE,
    )
    expect(store.getRule(rule.id)?.referenceCents).toBe(80000)
    expect(store.notifications(1, 30, ACCUMULATION_PRODUCT_CODE).total).toBe(0)
    store.commitQuote(
      { ...prices, activeDate: '2026-12-01' },
      'manual',
      stamp(),
      ACCUMULATION_PRODUCT_CODE,
    )
    expect(store.getRule(rule.id)?.referenceCents).toBe(79900)
    expect(store.notifications(1, 30, ACCUMULATION_PRODUCT_CODE).total).toBe(1)
    expect(store.notifications(1, 30, PRODUCT_CODE).total).toBe(0)
  })
})

describe('同笔邮件与设置', () => {
  it('两条记录合发一封，确认失败后按批补寄，接受后不会重发', async () => {
    const send = vi
      .fn<MailService['send']>()
      .mockRejectedValueOnce(new MailError('暂时失败', true))
      .mockResolvedValue(undefined)
    const app = openApp(send)
    app.store.updateSettings(smtp, stamp())
    const { alarm } = pair(app.store)
    await Promise.all([app.dispatchMail(), app.dispatchMail()])
    expect(send).toHaveBeenCalledTimes(1)
    const message = send.mock.calls[0]![1]
    expect(message.subject).toBe('金价提醒小助手｜如意金积存')
    expect(message.text.split('\n')).toEqual([
      '采集时间：2026/12/01 10:01:00（北京时间）',
      '产品：如意金积存',
      '买入价：799.00 元/克',
      '赎回价：790.00 元/克',
    ])
    expect(message.html.match(/<p>/g)).toHaveLength(4)
    expect(message.html).not.toMatch(/提醒条件|原追踪基准|黄金眼/)
    expect(app.store.getRule(alarm.id)?.completedAt).toBeTruthy()
    const rows = app.store.notifications().rows
    expect(rows).toHaveLength(2)
    expect(rows.every((row) => row.status === 'failed' && row.attemptCount === 1)).toBe(true)
    app.store.retryMail(rows[0]!.id)
    await app.dispatchMail()
    expect(send).toHaveBeenCalledTimes(2)
    expect(app.store.notifications().rows.every((row) => row.status === 'sent')).toBe(true)
    expect(() => app.store.retryMail(rows[1]!.id)).toThrow('无需补寄')
  })

  it('暂停移除同批未寄出的单项，其余规则仍会投递', async () => {
    const send = vi.fn<MailService['send']>().mockResolvedValue(undefined)
    const app = openApp(send)
    app.store.updateSettings(smtp, stamp())
    const { tracking, alarm } = pair(app.store)
    app.store.updateRule(tracking.id, { enabled: false }, stamp())
    await app.dispatchMail()
    expect(send).toHaveBeenCalledTimes(1)
    expect(send.mock.calls[0]![1].text).toContain('买入价：799.00 元/克')
    expect(app.store.notifications().rows).toMatchObject([
      { ruleId: alarm.id, status: 'sent' },
      { ruleId: tracking.id, status: 'cancelled' },
    ])
  })

  it('整批寄送中重启后待确认，补寄仍只发一封', async () => {
    const send = vi.fn<MailService['send']>().mockResolvedValue(undefined)
    const first = openApp(send, true)
    first.store.updateSettings(smtp, stamp())
    pair(first.store)
    expect(first.store.claimMail(stamp())).toHaveLength(2)
    await first.close()
    const restarted = openApp(send, true)
    await restarted.dispatchMail()
    expect(send).not.toHaveBeenCalled()
    const rows = restarted.store.notifications().rows
    expect(rows.every((row) => row.status === 'uncertain')).toBe(true)
    restarted.store.retryMail(rows[0]!.id)
    await restarted.dispatchMail()
    expect(send).toHaveBeenCalledTimes(1)
  })

  it('历史报价移出队列后仍使用触发时的两种价格', async () => {
    const send = vi.fn<MailService['send']>().mockResolvedValue(undefined)
    const app = openApp(send)
    app.store.updateSettings(smtp, stamp())
    app.store.createPriceAlert({ ...baseAlert, mode: 'once', priceType: 'redeem' }, stamp())
    quote(app.store, 81920, 80010)
    for (let index = 0; index < 10; index++) quote(app.store, 82100 + index, 80200)
    const event = app.store.notifications().rows[0]!
    expect(event).toMatchObject({ quoteId: null, priceCents: 80010, counterpartPriceCents: 81920 })
    await app.dispatchMail()
    expect(send.mock.calls[0]![1].text.split('\n').slice(-2)).toEqual([
      '买入价：819.20 元/克',
      '赎回价：800.10 元/克',
    ])
  })

  it('收件列表校验、去重和保存，单地址继续使用普通收件人', async () => {
    const parsed = settingsSchema.parse({
      ...smtp,
      recipientAddress: ' first@example.com，\nsecond@example.com; first@example.com ',
    })
    expect(parsed.recipientAddress).toBe('first@example.com, second@example.com')
    expect(settingsSchema.safeParse({ recipientAddress: 'a@example.com\nwrong' }).success).toBe(
      false,
    )
    const sendMail = vi.fn().mockResolvedValue({ accepted: [smtp.recipientAddress] })
    const transport = vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail,
      close: vi.fn(),
    } as unknown as ReturnType<typeof nodemailer.createTransport>)
    cleanups.push(() => {
      transport.mockRestore()
    })
    const mailer = new SmtpMailer()
    const app = openApp((settings, mail) => mailer.send(settings, mail))
    expect(app.store.updateSettings(parsed, stamp()).recipientAddress).toBe(parsed.recipientAddress)
    app.store.updateSettings(settingsSchema.parse(smtp), stamp())
    await app.sendTestEmail()
    expect(sendMail.mock.calls[0]![0]).toMatchObject({
      from: { name: '金价提醒小助手', address: smtp.fromAddress },
      to: smtp.recipientAddress,
      subject: '金价提醒小助手｜测试邮件',
    })
    expect(sendMail.mock.calls[0]![0]).not.toHaveProperty('bcc')
  })

  it('多地址使用密送，全部受理后完成，部分受理待确认并且不会自动重发', async () => {
    const recipients = ['first@example.com', 'second@example.com']
    const sendMail = vi
      .fn()
      .mockResolvedValueOnce({ accepted: recipients })
      .mockResolvedValueOnce({ accepted: [recipients[0]], rejected: [recipients[1]] })
    const transport = vi.spyOn(nodemailer, 'createTransport').mockReturnValue({
      sendMail,
      close: vi.fn(),
    } as unknown as ReturnType<typeof nodemailer.createTransport>)
    cleanups.push(() => {
      transport.mockRestore()
    })
    const mailer = new SmtpMailer()
    const app = openApp((settings, mail) => mailer.send(settings, mail))
    app.store.updateSettings(
      settingsSchema.parse({ ...smtp, recipientAddress: recipients.join('\n') }),
      stamp(),
    )
    await app.sendTestEmail()
    expect(app.store.getSettings().mailStatus.lastTest?.outcome).toBe('accepted')
    pair(app.store)
    await app.dispatchMail()
    await app.dispatchMail()
    expect(sendMail).toHaveBeenCalledTimes(2)
    for (const [envelope] of sendMail.mock.calls) {
      expect(envelope).toMatchObject({ bcc: recipients })
      expect(envelope).not.toHaveProperty('to')
    }
    const rows = app.store.notifications().rows
    expect(rows).toHaveLength(2)
    for (const row of rows) {
      expect(row).toMatchObject({ status: 'uncertain', attemptCount: 1 })
      expect(row.lastError).toContain('1/2')
    }
  })

  it('查价设置不影响已保存邮件的测试状态，更换连接资料后清除旧结果', async () => {
    const send = vi.fn<MailService['send']>().mockResolvedValue(undefined)
    const app = openApp(send)
    app.store.updateSettings(smtp, stamp())
    await app.sendTestEmail()
    const tested = app.store.getSettings().mailStatus
    expect(tested).toMatchObject({
      configured: true,
      lastTest: { outcome: 'accepted', testedAt: stamp() },
    })
    app.store.updateSettings({ collectionIntervalMinutes: 7 }, stamp())
    expect(app.store.getSettings().mailStatus).toEqual(tested)
    app.store.updateSettings({ recipientAddress: 'new@example.com' }, stamp())
    expect(app.store.getSettings().mailStatus).toEqual({ configured: true, lastTest: null })
    expect(app.store.getSettings()).not.toHaveProperty('smtpPassword')
  })

  it('仅保存当前邮件配置版本的测试结果', async () => {
    let resolveMail!: () => void
    const waiting = new Promise<void>((resolve) => {
      resolveMail = resolve
    })
    const app = openApp(() => waiting)
    app.store.updateSettings(smtp, stamp())
    const pending = app.sendTestEmail()
    const result = expect(pending).rejects.toThrow('配置已修改')
    app.store.updateSettings({ recipientAddress: 'later@example.com' }, stamp())
    resolveMail()
    await result
    expect(app.store.getSettings().mailStatus.lastTest).toBeNull()
  })
})

it('第五版 WAL 备份包含现有触发记录，升级保留旧规则和发送状态', () => {
  const path = join(folder, 'old.sqlite3')
  const old = new Database(path)
  try {
    old.pragma('journal_mode=WAL')
    old.pragma('wal_autocheckpoint=0')
    for (const migration of migrations.filter(({ version }) => version <= 5))
      old.exec(migration.sql)
    old.pragma('user_version=5')
    old.prepare('INSERT INTO market_archive_state(id,completed_at) VALUES(1,?)').run(stamp())
    old
      .prepare(
        "INSERT INTO alert_rules(id,name,price_type,condition,threshold_cents,created_at,updated_at) VALUES(1,'原规则','buy','lte',80000,?,?)",
      )
      .run(stamp(), stamp())
    old
      .prepare(
        "INSERT INTO alert_events(rule_id,rule_name,price_type,condition_label,previous_price_cents,price_cents,collected_at,created_at,status,attempt_count,product) VALUES(1,'原规则','buy','低于800',80100,79900,?,?,'uncertain',2,?)",
      )
      .run(stamp(), stamp(), PRODUCT_CODE)
    const upgraded = openStore(path)
    const backup = new Database(upgraded.migrationBackupPath!, { readonly: true })
    try {
      expect(backup.pragma('user_version', { simple: true })).toBe(5)
      expect(backup.prepare('SELECT status FROM alert_events').get()).toEqual({
        status: 'uncertain',
      })
    } finally {
      backup.close()
    }
    expect(upgraded.getRule(1)).toMatchObject({ mode: 'legacy', completedAt: null })
    expect(upgraded.notifications().rows).toMatchObject([
      {
        status: 'uncertain',
        attemptCount: 2,
        ruleMode: 'legacy',
        deliveryBatchId: null,
        counterpartPriceCents: null,
      },
    ])
    expect(old.pragma('foreign_key_check')).toEqual([])
    expect(old.pragma('user_version', { simple: true })).toBe(7)
    expect(alertMessage(upgraded.notifications().rows[0]!).text).toContain('赎回价：—')
  } finally {
    old.close()
  }
})

it('第六版事件从原报价或同一笔的相反价种事件恢复另一种价格', () => {
  const path = join(folder, 'snapshot.sqlite3')
  const old = new Database(path)
  try {
    for (const migration of migrations.filter(({ version }) => version <= 6))
      old.exec(migration.sql)
    old.pragma('user_version=6')
    old.prepare('INSERT INTO market_archive_state(id,completed_at) VALUES(1,?)').run(stamp())
    old
      .prepare(
        "INSERT INTO gold_quotes(id,product,buy_price_cents,redeem_price_cents,collected_at,source) VALUES(1,?,?,?,?,'manual')",
      )
      .run(PRODUCT_CODE, 79923, 78917, stamp())
    old
      .prepare(
        "INSERT INTO alert_rules(id,name,price_type,condition,threshold_cents,created_at,updated_at) VALUES(1,'原规则','buy','lte',80000,?,?),(2,'原规则','redeem','gte',80000,?,?)",
      )
      .run(stamp(), stamp(), stamp(), stamp())
    const event = old.prepare(
      "INSERT INTO alert_events(rule_id,quote_id,rule_name,price_type,condition_label,previous_price_cents,price_cents,collected_at,created_at,status,product,delivery_batch_id) VALUES(?,?,'原规则',?,'到价',80000,?,?,?,'uncertain',?,?)",
    )
    event.run(1, 1, 'buy', 79923, stamp(), stamp(), PRODUCT_CODE, null)
    event.run(1, null, 'buy', 79921, stamp(), stamp(), PRODUCT_CODE, 'same-query')
    event.run(2, null, 'redeem', 79920, stamp(), stamp(), PRODUCT_CODE, 'same-query')
    const upgraded = openStore(path)
    expect(upgraded.notifications().rows).toMatchObject([
      { priceCents: 79920, counterpartPriceCents: 79921 },
      { priceCents: 79921, counterpartPriceCents: 79920 },
      { priceCents: 79923, counterpartPriceCents: 78917 },
    ])
    const backup = new Database(upgraded.migrationBackupPath!, { readonly: true })
    try {
      expect(backup.pragma('user_version', { simple: true })).toBe(6)
      expect(backup.prepare('SELECT count(*) AS count FROM alert_events').get()).toEqual({
        count: 3,
      })
    } finally {
      backup.close()
    }
  } finally {
    old.close()
  }
})

it('持有写锁后重读迁移版本，热重载的另一实例已经升级时跳过重复 DDL', () => {
  const path = join(folder, 'reload.sqlite3')
  const peer = new Database(path)
  try {
    for (const migration of migrations.filter(({ version }) => version <= 6))
      peer.exec(migration.sql)
    peer.pragma('user_version=6')
    peer.prepare('INSERT INTO market_archive_state(id,completed_at) VALUES(1,?)').run(stamp())
    let advanced = false
    const opened = new Store(path, () => {
      if (!advanced) {
        advanced = true
        peer.transaction(() => {
          peer.exec(migrations.at(-1)!.sql)
          peer.pragma('user_version=7')
        })()
      }
      return stamp()
    })
    cleanups.push(() => opened.close())
    expect(peer.pragma('user_version', { simple: true })).toBe(7)
    expect(peer.pragma('foreign_key_check')).toEqual([])
    expect(opened.listRules()).toEqual([])
  } finally {
    peer.close()
  }
})
