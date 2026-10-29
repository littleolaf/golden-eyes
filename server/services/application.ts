/** 檔案功能：協調採集鎖、日歸檔保留策略、調度與郵件隊列；注入時鐘、採集及郵件供離線測試。輸出正式報價與狀態，API 不提供模擬價格入口；跨日維護不依賴監控啟用。 */
import { resolve } from 'node:path'
import { Store, mailConfigured } from '../database/store'
import { createIcbcCollector } from './gold-collector'
import { alertMessage, SmtpMailer, testMessage, type MailService } from './mailer'
import { AppError, MailError } from './errors'
import {
  PRODUCT_CODE,
  PRODUCTS,
  type ProductCode,
  type CollectedQuote,
  type GoldQuote,
  type Overview,
  type QuoteSource,
  type HistoryCleanupInput,
} from '../../shared/types'
interface ApplicationOptions {
  databasePath?: string
  collector?: (product: ProductCode, signal?: AbortSignal) => Promise<CollectedQuote>
  mailer?: MailService
  now?: () => Date
  automaticCollection?: boolean
}
// 每三十秒检查到期状态；可确认的暂时性邮件失败按一、五、十五分钟重试。
const TICK_INTERVAL = 30000
const MAIL_RETRY_DELAYS = [60000, 300000, 900000]
export class Application {
  readonly store: Store
  readonly automaticCollection: boolean
  private readonly collector: (
    product: ProductCode,
    signal?: AbortSignal,
  ) => Promise<CollectedQuote>
  private readonly mailer: MailService
  private readonly now: () => Date
  private interval?: ReturnType<typeof setInterval>
  private collection?: Promise<GoldQuote>
  private collectingProduct?: ProductCode
  private mailQueue?: Promise<void>
  private abort?: AbortController
  private closing = false
  private testingEmail = false
  private lastTestEmailAt: number | null = null
  private testEmailTask?: Promise<void>
  constructor(options: ApplicationOptions = {}) {
    this.now = options.now ?? (() => new Date())
    this.store = new Store(
      options.databasePath ?? resolve(process.env.DATABASE_PATH || './data/golden_eyes.sqlite3'),
      () => this.timestamp(),
    )
    this.collector = options.collector ?? createIcbcCollector()
    this.mailer = options.mailer ?? new SmtpMailer()
    // 开发与生产环境均默认启用；显式关闭或测试注入仍可暂停后台采集。
    this.automaticCollection =
      options.automaticCollection ?? process.env.GOLDEN_EYES_SCHEDULER_ENABLED !== 'false'
    this.store.recoverInterruptedMail()
    this.store.ensureSchedule(this.timestamp())
  }
  timestamp(): string {
    return this.now().toISOString()
  }
  overview(product: ProductCode = PRODUCT_CODE): Overview {
    const settings = this.store.getSettings()
    const active = this.automaticCollection && settings.monitoringEnabled
    const products = PRODUCTS.map(({ code }) => {
      const state = this.store.getMonitor(code)
      return {
        product: code,
        quote: this.store.latestQuote(code),
        monitor: {
          ...state,
          nextRunAt: active ? state.nextRunAt : null,
          automaticCollectionAvailable: this.automaticCollection,
          active,
          isCollecting: this.collectingProduct === code,
          collectionBusy: !!this.collection,
        },
      }
    })
    const selected = products.find((item) => item.product === product)!
    return {
      product,
      products,
      quote: selected.quote,
      settings,
      monitor: selected.monitor,
      enabledRuleCount: this.store.listRules(product).filter((rule) => rule.enabled).length,
      totalQuoteCount: this.store.quoteCount(product),
      latestNotification: this.store.notifications(1, 1, product).rows[0] ?? null,
    }
  }
  /** 手动查价不设等待间隔；自动和手动查价共用执行锁，完成后即可再次请求。 */
  collect(source: QuoteSource, product: ProductCode = PRODUCT_CODE): Promise<GoldQuote> {
    if (this.closing) throw new AppError('SHUTTING_DOWN', '服务正在停止，请稍后再试。', 503)
    if (this.collection) throw new AppError('COLLECTION_BUSY', '正在查价，请稍后查看结果。', 409)
    const now = this.timestamp()
    this.store.markAttempt(now, source === 'manual', product)
    this.abort = new AbortController()
    this.collectingProduct = product
    this.collection = this.performCollection(source, product, this.abort.signal)
    return this.collection
  }
  private async performCollection(
    source: QuoteSource,
    product: ProductCode,
    signal: AbortSignal,
  ): Promise<GoldQuote> {
    await Promise.resolve()
    try {
      const prices = await this.collector(product, signal)
      if (this.closing) throw new AppError('SHUTTING_DOWN', '采集已停止。', 503)
      if (
        ![
          prices.buyPriceCents,
          prices.redeemPriceCents,
          ...[prices.regularPriceCents, prices.highPriceCents, prices.lowPriceCents].filter(
            (value) => value != null,
          ),
        ].every((value) => Number.isSafeInteger(value) && value > 0)
      )
        throw new AppError('INVALID_QUOTE', '采集到的价格异常，未保存本次报价。', 502)
      const quote = this.store.commitQuote(prices, source, this.timestamp(), product)
      void this.dispatchMail().catch(() => console.error('邮件队列处理失败，请检查数据库。'))
      return quote
    } catch (error) {
      const failure =
        error instanceof AppError
          ? error
          : new AppError('COLLECTION_FAILED', '采集失败，请检查网络后重试。', 502)
      this.store.markCollectionFailure(failure.message, this.timestamp(), product)
      throw failure
    } finally {
      this.collection = undefined
      this.collectingProduct = undefined
      this.abort = undefined
    }
  }
  dispatchMail(): Promise<void> {
    if (this.mailQueue) return this.mailQueue
    this.mailQueue = this.performMailQueue()
    return this.mailQueue
  }
  /** SMTP 在数据库事务外执行；未知错误保守记录待确认，最多每次处理十条到期任务。 */
  private async performMailQueue(): Promise<void> {
    await Promise.resolve()
    try {
      for (let index = 0; index < 10 && !this.closing; index++) {
        const settings = this.store.getPrivateSettings()
        if (!mailConfigured(settings)) break
        const event = this.store.claimMail(this.timestamp())
        if (!event) break
        try {
          await this.mailer.send(settings, alertMessage(event))
          this.store.markMailSent(event.id, this.timestamp())
        } catch (error) {
          const failure =
            error instanceof MailError
              ? error
              : new MailError('邮件发送结果无法确认，请检查收件箱后再决定是否补寄。', false, true)
          const pause =
            failure.retryable && !failure.uncertain
              ? MAIL_RETRY_DELAYS[event.attemptCount - 1]
              : undefined
          this.store.markMailFailure(
            event.id,
            failure.message,
            failure.uncertain,
            pause !== undefined ? new Date(this.now().getTime() + pause).toISOString() : null,
          )
        }
      }
    } finally {
      this.mailQueue = undefined
    }
  }
  async tick(): Promise<void> {
    if (this.closing) return
    this.store.maintainHistory(this.timestamp())
    const settings = this.store.getSettings()
    // 两种产品分别恢复到期状态；一个接口失败不会阻止另一种产品继续采集。
    if (this.automaticCollection && settings.monitoringEnabled) {
      for (const { code } of PRODUCTS) {
        const next = this.store.getMonitor(code).nextRunAt
        if (this.closing || !this.store.getSettings().monitoringEnabled) break
        if (next && Date.parse(next) <= this.now().getTime() && !this.collection) {
          try {
            await this.collect('scheduled', code)
          } catch (error) {
            console.error(error instanceof AppError ? error.message : '后台采集失败。')
          }
        }
      }
    }
    if (!this.closing) await this.dispatchMail()
  }
  start(): void {
    if (this.interval || this.closing) return
    this.interval = setInterval(() => {
      void this.tick().catch(() => console.error('后台任务失败，请检查数据库。'))
    }, TICK_INTERVAL)
    this.interval.unref()
    void this.tick().catch(() => console.error('后台任务初始化失败。'))
  }
  /** 清理与整理只在采集、邮件任务空闲时进行；不启动或改变后台调度。 */
  private ensureStorageIdle(): void {
    if (this.closing) throw new AppError('SHUTTING_DOWN', '服务正在停止，请稍后再试。', 503)
    if (this.collection || this.mailQueue || this.testingEmail)
      throw new AppError('STORAGE_BUSY', '正在查价或处理邮件，请稍后再管理数据。', 409)
  }
  cleanupHistory(input: HistoryCleanupInput) {
    this.ensureStorageIdle()
    return this.store.cleanupHistory(input)
  }
  compactStorage() {
    this.ensureStorageIdle()
    return this.store.compactStorage()
  }
  /** 测试邮件仅确认服务器接受；一分钟冷却防止连续点击重复发送。 */
  async sendTestEmail(): Promise<void> {
    if (!mailConfigured(this.store.getPrivateSettings()))
      throw new AppError('MAIL_NOT_CONFIGURED', '请先保存完整的邮件配置。')
    if (this.testingEmail)
      throw new AppError('MAIL_BUSY', '正在发送测试邮件，请稍后查看收件箱。', 409)
    if (this.lastTestEmailAt !== null && this.now().getTime() - this.lastTestEmailAt < 60000)
      throw new AppError('MAIL_COOLDOWN', '一分钟内已发送过测试邮件，请稍后再试。', 429)
    this.lastTestEmailAt = this.now().getTime()
    this.testingEmail = true
    this.testEmailTask = Promise.resolve().then(() =>
      this.mailer.send(this.store.getPrivateSettings(), testMessage()),
    )
    try {
      await this.testEmailTask
    } finally {
      this.testingEmail = false
      this.testEmailTask = undefined
    }
  }
  async close(): Promise<void> {
    if (this.closing) return
    this.closing = true
    if (this.interval) clearInterval(this.interval)
    this.abort?.abort()
    this.mailer.close()
    await Promise.allSettled([this.collection, this.mailQueue, this.testEmailTask].filter(Boolean))
    this.store.close()
  }
}
const scope = globalThis as typeof globalThis & { goldenEyesApplication?: Application }
/** 一个服务实例共享连接和调度锁；退出及热更新由 Nitro 关闭钩子释放。 */
export function getApplication(): Application {
  return (scope.goldenEyesApplication ??= new Application())
}
export async function releaseApplication(app: Application): Promise<void> {
  await app.close()
  if (scope.goldenEyesApplication === app) scope.goldenEyesApplication = undefined
}
