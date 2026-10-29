/** 文件功能：在临时数据库、固定时钟和模拟邮件中验证完整链路、事务、调度、去重和恢复；不启动服务。 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import Database from 'better-sqlite3'
import { Application } from '../server/services/application'
import { CollectorError, MailError } from '../server/services/errors'
import { classifyMailError } from '../server/services/mailer'
import type { CollectedQuote, HistoryQuery, RuleInput } from '../shared/types'
import { PRODUCT_CODE, ACCUMULATION_PRODUCT_CODE } from '../shared/types'
import { parsePriceInput } from '../shared/format'
import { normalizeHistory, historyCsv } from '../server/utils/history'

let directory: string
let clock: number
let apps: Application[]
const rule: RuleInput = {
  product: PRODUCT_CODE,
  name: '低价提醒',
  priceType: 'buy',
  condition: 'lte',
  thresholdCents: 90000,
  enabled: true,
}
const allHistory: HistoryQuery = {
  product: PRODUCT_CODE,
  page: 1,
  pageSize: 200,
  onlyChanged: false,
  view: 'list',
  format: 'json',
}
const prices = (buy: number, redeem = 88000): CollectedQuote => ({
  buyPriceCents: buy,
  redeemPriceCents: redeem,
})
/** 每个测试使用独立文件，邮件接口为模拟函数，正式历史不会受到影响。 */
function makeApp(options: ConstructorParameters<typeof Application>[0] = {}) {
  const app = new Application({
    databasePath: join(directory, 'test.sqlite3'),
    automaticCollection: false,
    now: () => new Date(clock),
    collector: async () => prices(90500),
    mailer: { send: vi.fn(async () => {}), close: () => {} },
    ...options,
  })
  apps.push(app)
  return app
}
function configureMail(app: Application) {
  app.store.updateSettings(
    {
      smtpHost: 'mail.example.com',
      smtpPort: 465,
      smtpSecurity: 'tls',
      smtpUser: 'sender@example.com',
      smtpPassword: 'test-only-secret',
      fromAddress: 'sender@example.com',
      recipientAddress: 'reader@example.com',
    },
    app.timestamp(),
  )
}
function pendingEvent(app: Application) {
  configureMail(app)
  app.store.commitQuote(prices(90500), 'scheduled', app.timestamp())
  app.store.saveRule(rule, app.timestamp())
  clock += 60000
  app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())
  return app.store.notifications().rows[0]!
}
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'golden-eyes-test-'))
  clock = Date.parse('2026-10-08T00:00:00.000Z')
  apps = []
})
afterEach(async () => {
  for (const app of apps) await app.close()
  vi.unstubAllEnvs()
  rmSync(directory, { recursive: true, force: true })
})

describe('后台采集启动设置', () => {
  it.each([
    { name: '开发环境默认开启', mode: 'development', flag: undefined, enabled: true },
    { name: '生产环境默认开启', mode: 'production', flag: undefined, enabled: true },
    { name: '启动配置明确开启', mode: 'development', flag: 'true', enabled: true },
    { name: '启动配置明确关闭', mode: 'development', flag: 'false', enabled: false },
  ])('$name，并保留设置页的暂停选择', ({ mode, flag, enabled }) => {
    vi.stubEnv('NODE_ENV', mode)
    vi.stubEnv('GOLDEN_EYES_SCHEDULER_ENABLED', flag)
    const app = makeApp({ automaticCollection: undefined })
    expect(app.overview().monitor.automaticCollectionAvailable).toBe(enabled)
    expect(app.overview().monitor.active).toBe(enabled)
    app.store.updateSettings({ monitoringEnabled: false }, app.timestamp())
    expect(app.overview().monitor.active).toBe(false)
  })
})

describe('采集和提醒完整流程', () => {
  it('905 起点，899 → 899 → 898 → 899 → 901 的通知序列符合要求', async () => {
    const values = [90500, 89900, 89900, 89800, 89900, 90100]
    const send = vi.fn(async () => {})
    const app = makeApp({
      collector: async () => prices(values.shift()!),
      mailer: { send, close: () => {} },
    })
    configureMail(app)
    await app.collect('scheduled')
    app.store.saveRule(rule, app.timestamp())
    const triggered: boolean[] = []
    for (let index = 0; index < 5; index++) {
      clock += 60000
      const before = send.mock.calls.length
      await app.collect('scheduled')
      await app.dispatchMail()
      triggered.push(send.mock.calls.length > before)
    }
    expect(triggered).toEqual([true, false, true, true, false])
    expect(app.store.quoteCount()).toBe(5)
    expect(app.store.notifications().rows.every((event) => event.status === 'sent')).toBe(true)
    expect(
      new Set(app.store.notifications().rows.map((event) => `${event.ruleId}:${event.quoteId}`))
        .size,
    ).toBe(3)
  })
  it('只比较所监控的价格，区间包含两端', () => {
    const app = makeApp()
    app.store.commitQuote(prices(90500, 88000), 'scheduled', app.timestamp())
    app.store.saveRule(
      {
        name: '赎回区间',
        product: PRODUCT_CODE,
        priceType: 'redeem',
        condition: 'between',
        minCents: 87900,
        maxCents: 88100,
        enabled: true,
      },
      app.timestamp(),
    )
    app.store.commitQuote(prices(90600, 88000), 'scheduled', app.timestamp())
    expect(app.store.notifications().total).toBe(0)
    app.store.commitQuote(prices(90600, 87900), 'scheduled', app.timestamp())
    app.store.commitQuote(prices(90600, 88100), 'scheduled', app.timestamp())
    expect(app.store.notifications().total).toBe(2)
  })
  it('无报价的新规则，首笔采集只建立起点', () => {
    const app = makeApp()
    app.store.saveRule(rule, app.timestamp())
    app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())
    expect(app.store.notifications().total).toBe(0)
    app.store.commitQuote(prices(89800), 'scheduled', app.timestamp())
    expect(app.store.notifications().total).toBe(1)
  })
  it('条件修改和重新启用建立新起点，名称修改不修改条件', () => {
    const app = makeApp()
    app.store.commitQuote(prices(90500), 'scheduled', app.timestamp())
    const saved = app.store.saveRule(rule, app.timestamp())
    app.store.saveRule({ ...rule, enabled: false }, app.timestamp(), saved.id)
    app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())
    app.store.saveRule(rule, app.timestamp(), saved.id)
    app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())
    expect(app.store.notifications().total).toBe(0)
    app.store.saveRule(
      { ...rule, thresholdCents: 90100, name: '更新门槛' },
      app.timestamp(),
      saved.id,
    )
    app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())
    expect(app.store.notifications().total).toBe(0)
    app.store.commitQuote(prices(89800), 'scheduled', app.timestamp())
    expect(app.store.notifications().total).toBe(1)
  })
  it('高价包含门槛，并在离开条件后更新比较起点', () => {
    const app = makeApp()
    app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())
    app.store.saveRule({ ...rule, condition: 'gte' }, app.timestamp())
    for (const value of [90000, 90000, 89900, 90000])
      app.store.commitQuote(prices(value), 'scheduled', app.timestamp())
    expect(app.store.notifications().total).toBe(2)
  })
  it('采集失败保留最后成功报价并显示中文错误', async () => {
    const collector = vi
      .fn()
      .mockResolvedValueOnce(prices(90500))
      .mockRejectedValueOnce(new CollectorError('请求超时，请稍后重试。'))
    const app = makeApp({ collector })
    await app.collect('scheduled')
    clock += 60000
    await expect(app.collect('scheduled')).rejects.toThrow('请求超时')
    expect(app.overview().quote?.buyPriceCents).toBe(90500)
    expect(app.store.quoteCount()).toBe(1)
    expect(app.overview().monitor.lastError).toContain('请求超时')
  })
  it('评估中途失败回滚报价、事件和起点', () => {
    const app = makeApp()
    app.store.commitQuote(prices(90500), 'scheduled', app.timestamp())
    app.store.saveRule(rule, app.timestamp())
    const db = new Database(join(directory, 'test.sqlite3'))
    db.exec(
      "CREATE TRIGGER test_fail BEFORE UPDATE ON alert_rules BEGIN SELECT RAISE(ABORT, '模拟写入失败'); END;",
    )
    expect(() => app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())).toThrow(
      '模拟写入失败',
    )
    expect(app.store.quoteCount()).toBe(1)
    expect(app.store.notifications().total).toBe(0)
    db.exec('DROP TRIGGER test_fail')
    db.close()
    app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())
    expect(app.store.notifications().rows[0]?.previousPriceCents).toBe(90500)
  })
})

describe('邮件持久化和失败恢复', () => {
  it('密码留空保留，明确清除后删除，公开设置不含密码', () => {
    const app = makeApp()
    configureMail(app)
    app.store.updateSettings({ smtpPassword: '' }, app.timestamp())
    expect(app.store.getPrivateSettings().smtpPassword).toBe('test-only-secret')
    expect(JSON.stringify(app.store.getSettings())).not.toContain('test-only-secret')
    app.store.updateSettings({ clearSmtpPassword: true }, app.timestamp())
    expect(app.store.getSettings().smtpPasswordConfigured).toBe(false)
  })
  it('未配置时保留事件，配置后不自动补寄，手动补寄有效', async () => {
    const send = vi.fn(async () => {})
    const app = makeApp({ mailer: { send, close: () => {} } })
    app.store.commitQuote(prices(90500), 'scheduled', app.timestamp())
    app.store.saveRule(rule, app.timestamp())
    app.store.commitQuote(prices(89900), 'scheduled', app.timestamp())
    const event = app.store.notifications().rows[0]!
    expect(event.status).toBe('not_configured')
    configureMail(app)
    await app.dispatchMail()
    expect(send).not.toHaveBeenCalled()
    app.store.retryMail(event.id)
    await app.dispatchMail()
    expect(send).toHaveBeenCalledTimes(1)
    expect(() => app.store.retryMail(event.id)).toThrow('无需补寄')
  })
  it('暂时失败按一、五、十五分钟重试，第四次失败后停止', async () => {
    const send = vi.fn(async () => {
      throw new MailError('暂时失败', true)
    })
    const app = makeApp({ mailer: { send, close: () => {} } })
    const event = pendingEvent(app)
    await app.dispatchMail()
    for (const delay of [60000, 300000, 900000]) {
      expect(Date.parse(app.store.getEvent(event.id)!.nextAttemptAt!) - clock).toBe(delay)
      clock += delay - 1
      await app.tick()
      const before = send.mock.calls.length
      clock++
      await app.tick()
      expect(send.mock.calls.length).toBe(before + 1)
    }
    expect(send).toHaveBeenCalledTimes(4)
    expect(app.store.getEvent(event.id)?.nextAttemptAt).toBeNull()
    clock += 86400000
    await app.tick()
    expect(send).toHaveBeenCalledTimes(4)
  })
  it('不确定结果不自动重发，确认补寄后可以完成', async () => {
    const send = vi
      .fn()
      .mockRejectedValueOnce(new MailError('结果待确认', false, true))
      .mockResolvedValue(undefined)
    const app = makeApp({ mailer: { send, close: () => {} } })
    const event = pendingEvent(app)
    await app.dispatchMail()
    clock += 86400000
    await app.tick()
    expect(send).toHaveBeenCalledTimes(1)
    expect(app.store.getEvent(event.id)?.status).toBe('uncertain')
    app.store.retryMail(event.id)
    await app.dispatchMail()
    expect(app.store.getEvent(event.id)?.status).toBe('sent')
  })
  it('停用或删除取消未发送任务，保留历史', async () => {
    const app = makeApp()
    const event = pendingEvent(app)
    app.store.deleteRule(event.ruleId, app.timestamp())
    await app.dispatchMail()
    expect(app.store.notifications().total).toBe(1)
    expect(app.store.getEvent(event.id)?.status).toBe('cancelled')
    expect(app.store.listRules()).toHaveLength(0)
  })
  it('移除邮件配置取消积压自动重试', async () => {
    const app = makeApp()
    const event = pendingEvent(app)
    app.store.updateSettings({ smtpHost: '' }, app.timestamp())
    configureMail(app)
    await app.dispatchMail()
    expect(app.store.getEvent(event.id)?.status).toBe('not_configured')
  })
  it('发送中断后的重启标记待确认，不自动补寄', async () => {
    const first = makeApp()
    const event = pendingEvent(first)
    expect(first.store.claimMail(first.timestamp())?.id).toBe(event.id)
    await first.close()
    const send = vi.fn(async () => {})
    const second = makeApp({ mailer: { send, close: () => {} } })
    await second.dispatchMail()
    expect(second.store.getEvent(event.id)?.status).toBe('uncertain')
    expect(send).not.toHaveBeenCalled()
  })
  it('相同队列同时消费只发送一次', async () => {
    const send = vi.fn(async () => {})
    const app = makeApp({ mailer: { send, close: () => {} } })
    pendingEvent(app)
    await Promise.all([app.dispatchMail(), app.dispatchMail()])
    expect(send).toHaveBeenCalledTimes(1)
  })
  it('区分可确认的拒绝和正文阶段断线，不泄露原始异常', () => {
    expect(classifyMailError({ responseCode: 450, response: 'secret' }).retryable).toBe(true)
    expect(classifyMailError({ command: 'DATA', code: 'ESOCKET' }).uncertain).toBe(true)
    expect(classifyMailError({ code: 'EAUTH', message: 'password' }).message).not.toContain(
      'password',
    )
  })
})

describe('调度、历史和持久化', () => {
  it('手动与自动共用锁，采集完成后和重启后均可立即手动查价', async () => {
    let complete!: (quote: CollectedQuote) => void
    const app = makeApp({
      collector: () =>
        new Promise((resolve) => {
          complete = resolve
        }),
    })
    const first = app.collect('manual')
    await Promise.resolve()
    expect(app.overview().monitor.isCollecting).toBe(true)
    expect(app.overview(ACCUMULATION_PRODUCT_CODE).monitor.isCollecting).toBe(false)
    expect(app.overview(ACCUMULATION_PRODUCT_CODE).monitor.collectionBusy).toBe(true)
    expect(() => app.collect('scheduled', ACCUMULATION_PRODUCT_CODE)).toThrow('正在查价')
    expect(() => app.collect('manual')).toThrow('正在查价')
    complete(prices(90500))
    await first
    expect(app.overview().monitor.collectionBusy).toBe(false)
    const second = app.collect('manual')
    await Promise.resolve()
    complete(prices(90500))
    await second
    expect(app.store.quoteCount()).toBe(1)
    await app.close()
    const restarted = makeApp()
    await expect(restarted.collect('manual')).resolves.toMatchObject(prices(90500))
    expect(restarted.store.quoteCount()).toBe(1)
  })
  it('暂停和改变频率即时持久化，重启恢复且到期只追赶一次', async () => {
    const first = makeApp()
    await first.collect('scheduled')
    first.store.updateSettings({ collectionIntervalMinutes: 1 }, first.timestamp())
    const due = first.store.getMonitor().nextRunAt
    await first.close()
    clock += 300000
    const collector = vi.fn(async () => prices(90400))
    const restarted = makeApp({ automaticCollection: true, collector })
    expect(restarted.store.getMonitor().nextRunAt).toBe(due)
    await restarted.tick()
    await restarted.tick()
    expect(collector).toHaveBeenCalledTimes(2)
    restarted.store.updateSettings({ monitoringEnabled: false }, restarted.timestamp())
    clock += 600000
    await restarted.tick()
    expect(collector).toHaveBeenCalledTimes(2)
    expect(restarted.overview().monitor.nextRunAt).toBeNull()
  })
  it('如意金仅保存变价，仅看变价跨筛选边界比较，导出中文列', () => {
    const app = makeApp()
    app.store.commitQuote(prices(90500), 'scheduled', app.timestamp())
    clock += 60000
    app.store.commitQuote(prices(90500), 'scheduled', app.timestamp())
    clock += 60000
    app.store.commitQuote(prices(90400), 'scheduled', app.timestamp())
    expect(app.store.history(allHistory).total).toBe(2)
    expect(app.store.history({ ...allHistory, onlyChanged: true }).total).toBe(2)
    expect(
      app.store.history({ ...allHistory, from: '2026-10-08T00:00:30.000Z', onlyChanged: true })
        .total,
    ).toBe(1)
    expect(historyCsv(app.store.exportQuotes(allHistory))).toContain('买入价（元/克）')
    expect(historyCsv(app.store.exportQuotes(allHistory))).toContain('905.00')
  })
  it('北京时间日期包含整天，拒绝不存在的日历日期和反向区间', () => {
    expect(normalizeHistory({ ...allHistory, from: '2026-10-08', to: '2026-10-08' })).toMatchObject(
      { from: '2026-10-07T16:00:00.000Z', to: '2026-10-08T16:00:00.000Z' },
    )
    expect(() => normalizeHistory({ ...allHistory, from: '2026-02-30' })).toThrow('有效日期')
    expect(() => normalizeHistory({ ...allHistory, from: '2026-10-09', to: '2026-10-08' })).toThrow(
      '开始日期',
    )
  })
  it.each([1200, 1201, 1500])('历史 %i 条时图表正常返回并保留极值，完整历史仍能导出', (count) => {
    const app = makeApp()
    for (let index = 0; index < count; index++) {
      clock += 1000
      app.store.commitQuote(
        prices(
          index === 700 ? 11111 : index === 1000 ? 99999 : 90500,
          index === 750 ? 10101 : 88000,
        ),
        'scheduled',
        app.timestamp(),
        ACCUMULATION_PRODUCT_CODE,
      )
    }
    const result = app.store.history({
      ...allHistory,
      product: ACCUMULATION_PRODUCT_CODE,
      view: 'chart',
    })
    expect(result.total).toBe(count)
    if (count > 1200) expect(result.rows.length).toBeLessThan(count)
    else expect(result.rows).toHaveLength(count)
    expect(result.rows.some((row) => row.buyPriceCents === 11111)).toBe(true)
    expect(result.rows.some((row) => row.buyPriceCents === 99999)).toBe(true)
    expect(result.rows.some((row) => row.redeemPriceCents === 10101)).toBe(true)
    expect(
      app.store.exportQuotes({ ...allHistory, product: ACCUMULATION_PRODUCT_CODE }),
    ).toHaveLength(count)
  })
  it('十进制输入准确转换成整数分', () => {
    expect(parsePriceInput('909.19')).toBe(90919)
    expect(parsePriceInput('900.1')).toBe(90010)
    for (const value of ['0', '-1', '9.123', '1e3', 'abc'])
      expect(parsePriceInput(value)).toBeNull()
  })
})
