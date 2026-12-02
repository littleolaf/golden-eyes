/** 檔案功能：管理 SQLite 報價、日歸檔、提醒與設定。Store 以交易保存報價、規則進度和郵件批次，遷移前驗證含 WAL 的備份；回應隱藏 SMTP 密碼。 */
import Database from 'better-sqlite3'
import { mkdirSync, statSync } from 'node:fs'
import { basename, dirname, join } from 'node:path'
import { randomUUID } from 'node:crypto'
import { migrations } from './migrations'
import { MarketArchive, quoteColumns } from './market-archive'
import { AppError } from '../services/errors'
import { monitoredPrice, triggerReference } from '../services/alert-engine'
import { formatPrice, priceTypeLabel, ruleConditionLabel } from '../../shared/format'
import { calendarDay, dayBoundary } from '../../shared/dates'
import { continuityLimit, clipObservation } from '../utils/chart-history'
import {
  ACCUMULATION_PRODUCT_CODE,
  PRODUCT_CODE,
  PRODUCTS,
  type ProductCode,
  type AlertMode,
  type AlertRule,
  type MailTestResult,
  type PriceAlertInput,
  type RuleUpdate,
  type AppSettings,
  type CollectedQuote,
  type GoldQuote,
  type HistoryQuery,
  type HistoryResponse,
  type MarketChartQuery,
  type MarketChartResponse,
  type NotificationEvent,
  type NotificationsResponse,
  type QuoteSource,
  type RuleInput,
  type SettingsInput,
  type StorageStats,
  type HistoryCleanupFilter,
  type HistoryCleanupPreview,
  type HistoryCleanupInput,
  type HistoryCleanupResult,
} from '../../shared/types'

export type PrivateSettings = Omit<AppSettings, 'smtpPasswordConfigured' | 'mailStatus'> & {
  smtpPassword: string
  mailRevision: number
  lastMailTest: MailTestResult | null
}
type StoredRule = Omit<AlertRule, 'referenceCents'> & { baselinePriceCents: number | null }
type RuleRow = Omit<StoredRule, 'enabled' | 'thresholdCents' | 'minCents' | 'maxCents'> & {
  enabled: number
  thresholdCents: number | null
  minCents: number | null
  maxCents: number | null
}
type StoredMonitor = {
  nextRunAt: string | null
  lastAttemptAt: string | null
  lastSuccessAt: string | null
  lastError: string | null
  lastManualRequestedAt: string | null
}
const ruleColumns =
  'id, product, name, price_type AS priceType, condition, enabled, threshold_cents AS thresholdCents, min_cents AS minCents, max_cents AS maxCents, baseline_price_cents AS baselinePriceCents, created_at AS createdAt, updated_at AS updatedAt, last_triggered_at AS lastTriggeredAt, mode, completed_at AS completedAt'
const eventColumns =
  'id, product, rule_id AS ruleId, quote_id AS quoteId, rule_name AS ruleName, price_type AS priceType, condition_label AS conditionLabel, previous_price_cents AS previousPriceCents, price_cents AS priceCents, counterpart_price_cents AS counterpartPriceCents, collected_at AS collectedAt, created_at AS createdAt, status, attempt_count AS attemptCount, last_error AS lastError, next_attempt_at AS nextAttemptAt, sent_at AS sentAt, rule_mode AS ruleMode, delivery_batch_id AS deliveryBatchId'
const defaults: PrivateSettings = {
  monitoringEnabled: true,
  collectionIntervalMinutes: 1,
  smtpHost: '',
  smtpPort: 465,
  smtpSecurity: 'tls',
  smtpUser: '',
  smtpPassword: '',
  fromAddress: '',
  recipientAddress: '',
  mailRevision: 0,
  lastMailTest: null,
}

// 任一寄件或連線欄位變更即使本次測試結果失效。
const mailFields = [
  'smtpHost',
  'smtpPort',
  'smtpSecurity',
  'smtpUser',
  'smtpPassword',
  'fromAddress',
  'recipientAddress',
] as const
const activeMailRule = 'r.enabled=1 AND r.deleted_at IS NULL AND r.product=e.product'
const dueMail = "(e.status='pending' OR (e.status='failed' AND e.next_attempt_at<=?))"
const retryableMail = "e.status IN ('failed','uncertain','not_configured')"

/** 驗證已儲存的主機、地址與選用的認證欄位是否齊全。 */
export function mailConfigured(settings: PrivateSettings): boolean {
  return !!(
    settings.smtpHost &&
    settings.fromAddress &&
    settings.recipientAddress &&
    ((!settings.smtpUser && !settings.smtpPassword) || (settings.smtpUser && settings.smtpPassword))
  )
}
/** 回傳規則及追蹤基準，隱藏舊規則內部比較值。 */
function publicRule(row: RuleRow): AlertRule {
  const { baselinePriceCents, thresholdCents, minCents, maxCents, ...rest } = row
  return {
    ...rest,
    enabled: !!row.enabled,
    referenceCents: row.mode === 'trailing' ? baselinePriceCents : null,
    ...(thresholdCents === null ? {} : { thresholdCents }),
    ...(minCents === null ? {} : { minCents }),
    ...(maxCents === null ? {} : { maxCents }),
  }
}

/** 单进程共享连接；WAL 和繁忙等待降低读写冲突，迁移失败时不产生部分升级。 */
export class Store {
  private readonly db: Database.Database
  private readonly market: MarketArchive
  readonly migrationBackupPath: string | null
  constructor(
    path: string,
    private readonly now: () => string = () => new Date().toISOString(),
  ) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('busy_timeout = 5000')
    this.market = new MarketArchive(this.db)
    const version = this.db.pragma('user_version', { simple: true }) as number
    const latestVersion = migrations.at(-1)!.version
    if (version > latestVersion) {
      this.db.close()
      throw new Error('数据库版本较新，请使用对应版本的黄金眼。')
    }
    this.migrationBackupPath = null
    try {
      if (
        version > 0 &&
        (version < latestVersion || !this.market.isReady()) &&
        path !== ':memory:'
      ) {
        const folder = join(dirname(path), 'backups')
        mkdirSync(folder, { recursive: true })
        this.migrationBackupPath = join(
          folder,
          `${basename(path)}.v${version}-${this.now().replace(/[:.]/g, '-')}-${randomUUID().slice(0, 8)}.sqlite3`,
        )
        // VACUUM INTO 從連線的一致性視圖複製，包含尚在 WAL 中的已提交資料。
        this.db.prepare('VACUUM INTO ?').run(this.migrationBackupPath)
        const backup = new Database(this.migrationBackupPath, { readonly: true })
        try {
          if (backup.pragma('integrity_check', { simple: true }) !== 'ok')
            throw new Error('迁移备份校验失败，原数据未升级。')
        } finally {
          backup.close()
        }
      }
      // 備份與交易之間，另一個熱重載實例可能已完成升級；先取得寫入鎖再確認版本。
      this.db
        .transaction(() => {
          const currentVersion = this.db.pragma('user_version', { simple: true }) as number
          if (currentVersion > latestVersion)
            throw new Error('数据库版本较新，请使用对应版本的黄金眼。')
          for (const migration of migrations.filter((item) => item.version > currentVersion)) {
            this.db.exec(migration.sql)
            if (migration.version >= 4) {
              if (!this.market.isReady()) {
                this.market.backfill()
                this.market.markReady(this.now())
              }
              this.market.prune(this.now())
              if ((this.db.pragma('foreign_key_check') as unknown[]).length)
                throw new Error('迁移关联校验失败，已回滚。')
            }
            this.db.pragma(`user_version = ${migration.version}`)
          }
          // 舊版可能只更新結構；封存完成後才能收縮過期明細。
          if (!this.market.isReady()) {
            this.market.backfill()
            this.market.markReady(this.now())
            this.market.prune(this.now())
          }
        })
        .immediate()
    } catch (error) {
      this.db.close()
      throw error
    }
    this.db
      .prepare('INSERT OR IGNORE INTO app_settings(id, value) VALUES(1, ?)')
      .run(JSON.stringify(defaults))
    // 共享连接随服务重新初始化时另起采集区间，短时间重启也不能跨越旧进程的停采段。
    this.db.prepare('UPDATE scheduler_state SET continuity_interrupted=1').run()
    this.maintainHistory(this.now())
  }
  getPrivateSettings(): PrivateSettings {
    return {
      ...defaults,
      ...JSON.parse(
        (this.db.prepare('SELECT value FROM app_settings WHERE id=1').get() as { value: string })
          .value,
      ),
    }
  }
  getSettings(): AppSettings {
    const privateSettings = this.getPrivateSettings()
    const { smtpPassword, mailRevision: _revision, lastMailTest, ...settings } = privateSettings
    return {
      ...settings,
      smtpPasswordConfigured: !!smtpPassword,
      mailStatus: { configured: mailConfigured(privateSettings), lastTest: lastMailTest },
    }
  }
  /** 分區更新設定。留空保留密碼，變更郵件配置會清空舊測試，採集變更重算下次執行時間。 */
  updateSettings(input: SettingsInput, now: string): AppSettings {
    return this.db.transaction(() => {
      const previous = this.getPrivateSettings()
      const { smtpPassword, clearSmtpPassword, ...fields } = input
      const next = { ...previous, ...fields }
      if (clearSmtpPassword) next.smtpPassword = ''
      else if (smtpPassword) next.smtpPassword = smtpPassword
      if (mailFields.some((field) => next[field] !== previous[field])) {
        next.mailRevision += 1
        next.lastMailTest = null
      }
      this.db.prepare('UPDATE app_settings SET value=? WHERE id=1').run(JSON.stringify(next))
      if (
        next.monitoringEnabled !== previous.monitoringEnabled ||
        next.collectionIntervalMinutes !== previous.collectionIntervalMinutes
      ) {
        // 频率变化和监控启停都结束旧的连续区间；下一次成功查价建立新的起点。
        this.db.prepare('UPDATE scheduler_state SET continuity_interrupted=1').run()
        for (const { code } of PRODUCTS) {
          const due = next.monitoringEnabled
            ? this.latestQuote(code)
              ? new Date(Date.parse(now) + next.collectionIntervalMinutes * 60000).toISOString()
              : now
            : null
          this.db.prepare('UPDATE scheduler_state SET next_run_at=? WHERE product=?').run(due, code)
        }
      }
      // 取消邮件配置后，等待中的事件转为记录，不在重新配置时自动积压补寄。
      if (!mailConfigured(next))
        this.db
          .prepare(
            "UPDATE alert_events SET status='not_configured', next_attempt_at=NULL WHERE status IN ('pending','failed')",
          )
          .run()
      return this.getSettings()
    })()
  }
  /** 測試期間若配置已變更，丟棄先前配置的結果。 */
  saveMailTest(revision: number, result: MailTestResult): boolean {
    return this.db.transaction(() => {
      const settings = this.getPrivateSettings()
      if (settings.mailRevision !== revision) return false
      settings.lastMailTest = result
      this.db.prepare('UPDATE app_settings SET value=? WHERE id=1').run(JSON.stringify(settings))
      return true
    })()
  }

  latestQuote(product: ProductCode = PRODUCT_CODE): GoldQuote | null {
    return this.market.latest(product)
  }
  /** 啟動與跨日調度均可呼叫；即使監控暫停也會收縮昨日明細。 */
  maintainHistory(now: string): void {
    this.db.transaction(() => this.market.prune(now))()
  }
  quoteCount(product: ProductCode = PRODUCT_CODE): number {
    return (
      this.db.prepare('SELECT COUNT(*) AS total FROM gold_quotes WHERE product=?').get(product) as {
        total: number
      }
    ).total
  }
  listRules(product?: ProductCode): AlertRule[] {
    return (
      this.db
        .prepare(
          `SELECT ${ruleColumns} FROM alert_rules WHERE deleted_at IS NULL${product ? ' AND product=?' : ''} ORDER BY id DESC`,
        )
        .all(...(product ? [product] : [])) as RuleRow[]
    ).map(publicRule)
  }
  getRule(id: number): AlertRule | null {
    const row = this.db
      .prepare(`SELECT ${ruleColumns} FROM alert_rules WHERE id=? AND deleted_at IS NULL`)
      .get(id) as RuleRow | undefined
    return row ? publicRule(row) : null
  }
  /** 新規則由價種決定方向與名稱，同一產品每個方向僅能建立一條追蹤。 */
  createPriceAlert(input: PriceAlertInput, now: string): AlertRule {
    return this.saveRule(
      {
        product: input.product,
        priceType: input.priceType,
        condition: input.priceType === 'buy' ? 'lte' : 'gte',
        thresholdCents: input.thresholdCents,
        enabled: input.enabled,
        name: `${priceTypeLabel(input.priceType, input.product)}${input.mode === 'trailing' ? '追踪' : '到价提醒'}`,
      },
      now,
      undefined,
      input.mode,
    )
  }

  /** 儲存新規則或編輯舊規則；舊規則於變更條件或再次啟用時建立比較起點。 */
  saveRule(input: RuleInput, now: string, id?: number, mode: AlertMode = 'legacy'): AlertRule {
    return this.db.transaction(() => {
      const old = id
        ? (this.db
            .prepare(`SELECT ${ruleColumns} FROM alert_rules WHERE id=? AND deleted_at IS NULL`)
            .get(id) as RuleRow | undefined)
        : undefined
      if (id && !old) throw new AppError('RULE_NOT_FOUND', '这条提醒已不存在。', 404)
      if (old && old.mode !== 'legacy')
        throw new AppError('INVALID_RULE_UPDATE', '请单独修改目标价或追踪基准。', 409)
      if (
        mode === 'trailing' &&
        this.db
          .prepare(
            "SELECT id FROM alert_rules WHERE product=? AND price_type=? AND mode='trailing' AND deleted_at IS NULL",
          )
          .get(input.product, input.priceType)
      )
        throw new AppError('TRACKING_EXISTS', '这个方向已设有连续追踪，请编辑现有基准。', 409)
      const reset =
        !old ||
        (!old.enabled && input.enabled) ||
        old.product !== input.product ||
        old.priceType !== input.priceType ||
        old.condition !== input.condition ||
        old.thresholdCents !== (input.thresholdCents ?? null) ||
        old.minCents !== (input.minCents ?? null) ||
        old.maxCents !== (input.maxCents ?? null)
      let baseline = old?.baselinePriceCents ?? null
      if (mode === 'trailing') baseline = input.thresholdCents!
      if (mode === 'legacy' && reset) {
        const latest = this.latestQuote(input.product)
        baseline = latest ? monitoredPrice(latest, input.priceType) : null
      }
      const values = [
        input.product,
        input.name,
        input.priceType,
        input.condition,
        input.thresholdCents ?? null,
        input.minCents ?? null,
        input.maxCents ?? null,
        Number(input.enabled),
        baseline,
        now,
      ]
      let target = id
      if (old)
        this.db
          .prepare(
            'UPDATE alert_rules SET product=?, name=?, price_type=?, condition=?, threshold_cents=?, min_cents=?, max_cents=?, enabled=?, baseline_price_cents=?, updated_at=? WHERE id=?',
          )
          .run(...values, id!)
      else
        target = Number(
          this.db
            .prepare(
              'INSERT INTO alert_rules(product,name,price_type,condition,threshold_cents,min_cents,max_cents,enabled,baseline_price_cents,updated_at,created_at,mode) VALUES(?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .run(...values, now, mode).lastInsertRowid,
        )
      if (!input.enabled || (old && old.product !== input.product)) this.cancelUnsent(target!)
      return this.getRule(target!)!
    })()
  }
  /** 啟停保留追蹤基準與完成時間；重設基準、修改目標和再次啟用皆為明確操作。 */
  updateRule(id: number, input: RuleUpdate, now: string): AlertRule {
    return this.db.transaction(() => {
      const rule = this.getRule(id)
      if (!rule) throw new AppError('RULE_NOT_FOUND', '这条提醒已不存在。', 404)
      if ('enabled' in input) {
        if (rule.mode === 'legacy') return this.saveRule({ ...rule, ...input }, now, id)
        this.db
          .prepare('UPDATE alert_rules SET enabled=?,updated_at=? WHERE id=?')
          .run(Number(input.enabled), now, id)
        if (!input.enabled) this.cancelUnsent(id)
      } else if ('rearm' in input) {
        if (rule.mode !== 'once')
          throw new AppError('INVALID_REARM', '只有一次性提醒可以再次启用。', 409)
        if (rule.completedAt)
          this.db
            .prepare('UPDATE alert_rules SET enabled=1,completed_at=NULL,updated_at=? WHERE id=?')
            .run(now, id)
      } else {
        if (rule.mode === 'legacy')
          throw new AppError('INVALID_RULE_UPDATE', '请编辑原有规则的完整条件。', 409)
        this.db
          .prepare(
            'UPDATE alert_rules SET threshold_cents=?,baseline_price_cents=?,updated_at=? WHERE id=?',
          )
          .run(
            input.thresholdCents,
            rule.mode === 'trailing' ? input.thresholdCents : null,
            now,
            id,
          )
      }
      return this.getRule(id)!
    })()
  }

  /** 取消規則確定未送出的項目；正在傳送的項目由 SMTP 結果更新。 */
  private cancelUnsent(id: number): void {
    this.db
      .prepare(
        "UPDATE alert_events SET status='cancelled', next_attempt_at=NULL WHERE rule_id=? AND status IN ('pending','failed','not_configured')",
      )
      .run(id)
  }
  deleteRule(id: number, now: string): void {
    this.db.transaction(() => {
      if (!this.getRule(id)) throw new AppError('RULE_NOT_FOUND', '这条提醒已不存在。', 404)
      this.db
        .prepare('UPDATE alert_rules SET enabled=0, deleted_at=?, updated_at=? WHERE id=?')
        .run(now, now, id)
      this.cancelUnsent(id)
    })()
  }
  /** 每次成功同步快照、日歸檔、提醒及明細；如意金只新增變價，積存金保留當日每次查詢。 */
  commitQuote(
    prices: CollectedQuote,
    source: QuoteSource,
    now: string,
    product: ProductCode = PRODUCT_CODE,
  ): GoldQuote {
    return this.db.transaction(() => {
      const previous = this.latestQuote(product)
      const queueTail =
        product === PRODUCT_CODE
          ? (this.db
              .prepare(
                `SELECT ${quoteColumns} FROM gold_quotes WHERE product=? ORDER BY collected_at DESC,id DESC LIMIT 1`,
              )
              .get(product) as GoldQuote | undefined)
          : undefined
      const settings = this.getPrivateSettings()
      const monitor = this.getMonitor(product)
      const interrupted = (
        this.db
          .prepare(
            'SELECT continuity_interrupted AS interrupted FROM scheduler_state WHERE product=?',
          )
          .get(product) as { interrupted: number }
      ).interrupted
      const limit = continuityLimit(settings.collectionIntervalMinutes)
      const elapsed = monitor.lastSuccessAt
        ? Date.parse(now) - Date.parse(monitor.lastSuccessAt)
        : NaN
      const connected = !!previous && !interrupted && elapsed >= 0 && elapsed <= limit
      const unchanged =
        product === PRODUCT_CODE &&
        queueTail &&
        queueTail.buyPriceCents === prices.buyPriceCents &&
        queueTail.redeemPriceCents === prices.redeemPriceCents
      const quoteId = unchanged
        ? queueTail.id
        : Number(
            this.db
              .prepare(
                'INSERT INTO gold_quotes(product,buy_price_cents,redeem_price_cents,regular_price_cents,high_price_cents,low_price_cents,collected_at,source,observation_spans,break_before,continuity_limit_ms,active_date,regular_date) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)',
              )
              .run(
                product,
                prices.buyPriceCents,
                prices.redeemPriceCents,
                prices.regularPriceCents ?? null,
                prices.highPriceCents ?? null,
                prices.lowPriceCents ?? null,
                now,
                source,
                product === PRODUCT_CODE ? JSON.stringify([{ from: now, to: now }]) : '[]',
                Number(!connected),
                limit,
                prices.activeDate ?? null,
                prices.regularDate ?? null,
              ).lastInsertRowid,
          )
      const quote: GoldQuote = unchanged
        ? queueTail
        : { ...prices, id: quoteId, product, collectedAt: now, source }
      this.market.archive({ ...quote, collectedAt: now, source })
      this.market.snapshot(quote)
      const rules = this.db
        .prepare(
          `SELECT ${ruleColumns} FROM alert_rules WHERE product=? AND enabled=1 AND deleted_at IS NULL`,
        )
        .all(product) as RuleRow[]
      let deliveryBatchId: string | undefined
      const priorMarketDay =
        product === ACCUMULATION_PRODUCT_CODE &&
        prices.activeDate &&
        prices.activeDate !== calendarDay(new Date(now))
      for (const row of rules) {
        const rule = publicRule(row)
        if (rule.mode !== 'legacy' && priorMarketDay) continue
        const price = monitoredPrice(prices, rule.priceType)
        const reference = triggerReference(rule, row.baselinePriceCents, price)
        if (reference !== null) {
          deliveryBatchId ??= randomUUID()
          const condition =
            rule.mode === 'trailing'
              ? `${rule.priceType === 'buy' ? '低于' : '高于'}追踪基准 ${formatPrice(reference)} 元/克`
              : ruleConditionLabel(rule)
          this.db
            .prepare(
              'INSERT INTO alert_events(product,rule_id,quote_id,rule_name,price_type,condition_label,previous_price_cents,price_cents,counterpart_price_cents,collected_at,created_at,status,rule_mode,delivery_batch_id) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
            )
            .run(
              product,
              rule.id,
              quoteId,
              rule.name,
              rule.priceType,
              condition,
              reference,
              price,
              rule.priceType === 'buy' ? prices.redeemPriceCents : prices.buyPriceCents,
              now,
              now,
              mailConfigured(settings) ? 'pending' : 'not_configured',
              rule.mode,
              deliveryBatchId,
            )
          this.db
            .prepare(
              'UPDATE alert_rules SET last_triggered_at=?, completed_at=?, baseline_price_cents=? WHERE id=?',
            )
            .run(
              now,
              rule.mode === 'once' ? now : null,
              rule.mode === 'trailing' ? price : row.baselinePriceCents,
              rule.id,
            )
        }
        if (rule.mode === 'legacy') {
          this.db
            .prepare('UPDATE alert_rules SET baseline_price_cents=? WHERE id=?')
            .run(price, rule.id)
        }
      }
      const next = settings.monitoringEnabled
        ? new Date(Date.parse(now) + settings.collectionIntervalMinutes * 60000).toISOString()
        : null
      this.db
        .prepare(
          'UPDATE scheduler_state SET last_success_at=?, last_error=NULL, next_run_at=?, continuity_interrupted=0 WHERE product=?',
        )
        .run(now, next, product)
      this.market.prune(now)
      return quote
    })()
  }
  getMonitor(product: ProductCode = PRODUCT_CODE): StoredMonitor {
    return this.db
      .prepare(
        'SELECT next_run_at AS nextRunAt, last_attempt_at AS lastAttemptAt, last_success_at AS lastSuccessAt, last_error AS lastError, last_manual_requested_at AS lastManualRequestedAt FROM scheduler_state WHERE product=?',
      )
      .get(product) as StoredMonitor
  }
  ensureSchedule(now: string): void {
    const settings = this.getSettings()
    for (const { code } of PRODUCTS) {
      if (settings.monitoringEnabled && !this.getMonitor(code).nextRunAt)
        this.db
          .prepare('UPDATE scheduler_state SET next_run_at=? WHERE product=?')
          .run(
            this.latestQuote(code)
              ? new Date(Date.parse(now) + settings.collectionIntervalMinutes * 60000).toISOString()
              : now,
            code,
          )
    }
  }
  markAttempt(now: string, manual: boolean, product: ProductCode = PRODUCT_CODE): void {
    this.db
      .prepare(
        'UPDATE scheduler_state SET last_attempt_at=?, last_manual_requested_at=CASE WHEN ?=1 THEN ? ELSE last_manual_requested_at END WHERE product=?',
      )
      .run(now, Number(manual), now, product)
  }
  markCollectionFailure(error: string, now: string, product: ProductCode = PRODUCT_CODE): void {
    const settings = this.getSettings()
    this.db
      .prepare(
        'UPDATE scheduler_state SET last_error=?, next_run_at=?, continuity_interrupted=1 WHERE product=?',
      )
      .run(
        error,
        settings.monitoringEnabled
          ? new Date(Date.parse(now) + settings.collectionIntervalMinutes * 60000).toISOString()
          : null,
        product,
      )
  }
  /** 列表與匯出只查保留的明細；積存金強制當日範圍，舊日期參數只能縮小結果。 */
  private historyFilter(query: HistoryQuery): { where: string; params: Record<string, string> } {
    const filters = ['q.product = @product']
    const params: Record<string, string> = { product: query.product }
    if (query.product !== PRODUCT_CODE) {
      params.today = dayBoundary(calendarDay(new Date(this.now())))
      params.tomorrow = new Date(Date.parse(params.today) + 86400000).toISOString()
      filters.push('q.collected_at >= @today', 'q.collected_at < @tomorrow')
    }
    if (query.from) {
      filters.push('q.collected_at >= @from')
      params.from = query.from
    }
    if (query.to) {
      filters.push('q.collected_at < @to')
      params.to = query.to
    }
    if (query.onlyChanged)
      filters.push(
        'NOT EXISTS (SELECT 1 FROM gold_quotes p WHERE p.id=(SELECT id FROM gold_quotes WHERE product=q.product AND id<q.id ORDER BY id DESC LIMIT 1) AND p.buy_price_cents=q.buy_price_cents AND p.redeem_price_cents=q.redeem_price_cents AND p.regular_price_cents IS q.regular_price_cents)',
      )
    return { where: `WHERE ${filters.join(' AND ')}`, params }
  }
  /** 新行情介面讀取獨立日歸檔或當日分時，不因明細收縮而失去長期走勢。 */
  marketChart(query: MarketChartQuery): MarketChartResponse {
    return this.market.read(query, this.now())
  }
  /** 舊圖表請求轉接每日首價或當日分時；列表及 CSV 不再使用圖表日期篩選。 */
  history(query: HistoryQuery): HistoryResponse {
    if (query.view === 'chart') {
      const data = this.marketChart({
        product: query.product,
        mode: query.product === PRODUCT_CODE ? 'daily' : 'intraday',
        range: 'fiveYears',
      })
      const rows = data.rows.filter(
        (row) =>
          (!query.from || row.collectedAt >= query.from) &&
          (!query.to || row.collectedAt < query.to),
      )
      return {
        product: query.product,
        rows,
        total: rows.length,
        page: 1,
        pageSize: rows.length,
        from: query.from,
        to: query.to,
        observedUntil: data.observedUntil,
        chart: {
          observations: [],
          gaps: data.chart.gaps.flatMap((gap) => {
            const clipped = clipObservation(gap, query.from, query.to)
            return clipped ? [clipped] : []
          }),
        },
      }
    }
    const { where, params } = this.historyFilter(query)
    const total = (
      this.db.prepare(`SELECT COUNT(*) AS total FROM gold_quotes q ${where}`).get(params) as {
        total: number
      }
    ).total
    const rows = this.db
      .prepare(
        `SELECT ${quoteColumns} FROM gold_quotes q ${where} ORDER BY collected_at DESC,id DESC LIMIT @limit OFFSET @offset`,
      )
      .all({
        ...params,
        limit: query.pageSize,
        offset: (query.page - 1) * query.pageSize,
      }) as GoldQuote[]
    return {
      product: query.product,
      day: calendarDay(new Date(this.now())),
      rows,
      total,
      page: query.page,
      pageSize: query.pageSize,
      from: query.from,
      to: query.to,
      observedUntil: this.getMonitor(query.product).lastSuccessAt,
    }
  }
  /** 匯出目前保留的報價；如意金至多十次變價，積存金只含當日查詢。 */
  exportQuotes(query: HistoryQuery): GoldQuote[] {
    const { where, params } = this.historyFilter(query)
    return this.db
      .prepare(`SELECT ${quoteColumns} FROM gold_quotes q ${where} ORDER BY collected_at,id`)
      .all(params) as GoldQuote[]
  }
  /** 统计实际主文件与日志占用、可复用页和两种产品记录范围；读取不执行整理或清理。 */
  storageStats(): StorageStats {
    const pageSize = this.db.pragma('page_size', { simple: true }) as number
    const memory = this.db.name === ':memory:'
    const fileSize = (suffix = '') =>
      statSync(`${this.db.name}${suffix}`, { throwIfNoEntry: false })?.size ?? 0
    const databaseBytes = memory
      ? (this.db.pragma('page_count', { simple: true }) as number) * pageSize
      : fileSize()
    const auxiliaryBytes = memory ? 0 : fileSize('-wal') + fileSize('-shm')
    const products = PRODUCTS.map(({ code }) => ({
      product: code,
      archiveCount: this.market.count(code),
      ...(this.db
        .prepare(
          'SELECT COUNT(*) AS count, MIN(collected_at) AS oldestAt, MAX(collected_at) AS newestAt FROM gold_quotes WHERE product=?',
        )
        .get(code) as { count: number; oldestAt: string | null; newestAt: string | null }),
    }))
    return {
      totalBytes: databaseBytes + auxiliaryBytes,
      databaseBytes,
      auxiliaryBytes,
      reusableBytes: (this.db.pragma('freelist_count', { simple: true }) as number) * pageSize,
      quoteCount: products.reduce((sum, item) => sum + item.count, 0),
      archiveCount: products.reduce((sum, item) => sum + item.archiveCount, 0),
      notificationCount: (
        this.db.prepare('SELECT COUNT(*) AS count FROM alert_events').get() as { count: number }
      ).count,
      products,
      checkedAt: new Date().toISOString(),
    }
  }
  /** 手動清理僅移除明細；最新快照、日歸檔與提醒價格快照獨立保留。 */
  private cleanupScope(input: HistoryCleanupFilter) {
    const params = { before: dayBoundary(input.before), product: input.product }
    const productClause = input.product === 'all' ? '' : ' AND q.product=@product'
    const eventClause = input.product === 'all' ? '' : ' AND e.product=@product'
    const older = `q.collected_at < @before${productClause}`
    const completed = `e.created_at < @before AND e.status IN ('sent','cancelled')${eventClause}`
    return { params, older, completed, removable: older }
  }
  /** 只读计算可清理及受保护条数，供确认弹窗展示；不删除或整理任何数据。 */
  previewCleanup(input: HistoryCleanupFilter): HistoryCleanupPreview {
    const { params, older, completed, removable } = this.cleanupScope(input)
    const count = (sql: string) => (this.db.prepare(sql).get(params) as { count: number }).count
    const quoteCount = count(`SELECT COUNT(*) AS count FROM gold_quotes q WHERE ${removable}`)
    return {
      product: input.product,
      before: input.before,
      includeCompletedNotifications: input.includeCompletedNotifications,
      quoteCount,
      notificationCount: input.includeCompletedNotifications
        ? count(`SELECT COUNT(*) AS count FROM alert_events e WHERE ${completed}`)
        : 0,
      protectedQuoteCount:
        count(`SELECT COUNT(*) AS count FROM gold_quotes q WHERE ${older}`) - quoteCount,
    }
  }
  /** 事务内重新校对预览条数；有变化则要求重预览，删除不改规则、起点、配置或调度。 */
  cleanupHistory(input: HistoryCleanupInput): HistoryCleanupResult {
    if (input.confirmed !== true)
      throw new AppError('CLEANUP_NOT_CONFIRMED', '请先预览并确认清理范围。')
    const result = this.db.transaction(() => {
      const preview = this.previewCleanup(input)
      if (
        preview.quoteCount !== input.expectedQuoteCount ||
        preview.notificationCount !== input.expectedNotificationCount
      )
        throw new AppError('CLEANUP_CHANGED', '数据已变化，请重新预览后再确认清理。', 409)
      const { params, completed, removable } = this.cleanupScope(input)
      const deletedNotificationCount = input.includeCompletedNotifications
        ? this.db.prepare(`DELETE FROM alert_events AS e WHERE ${completed}`).run(params).changes
        : 0
      const deletedQuoteCount = this.db
        .prepare(`DELETE FROM gold_quotes AS q WHERE ${removable}`)
        .run(params).changes
      return { deletedQuoteCount, deletedNotificationCount }
    })()
    return { ...result, stats: this.storageStats() }
  }
  /** 删除后的空页可继续复用；用户主动整理时才重建主文件并收回日志空间。 */
  compactStorage(): StorageStats {
    if (this.db.name !== ':memory:') {
      const checkpoint = this.db.pragma('wal_checkpoint(TRUNCATE)') as { busy: number }[]
      if (checkpoint.some((item) => item.busy))
        throw new AppError('STORAGE_BUSY', '数据正在被使用，请稍后再整理存储。', 409)
    }
    this.db.exec('VACUUM')
    if (this.db.name !== ':memory:') this.db.pragma('wal_checkpoint(TRUNCATE)')
    return this.storageStats()
  }
  notifications(page = 1, pageSize = 30, product?: ProductCode): NotificationsResponse {
    const where = product ? 'WHERE product=?' : ''
    const params = product ? [product] : []
    return {
      product,
      rows: this.db
        .prepare(
          `SELECT ${eventColumns} FROM alert_events ${where} ORDER BY id DESC LIMIT ? OFFSET ?`,
        )
        .all(...params, pageSize, (page - 1) * pageSize) as NotificationEvent[],
      total: (
        this.db.prepare(`SELECT COUNT(*) AS total FROM alert_events ${where}`).get(...params) as {
          total: number
        }
      ).total,
      page,
      pageSize,
    }
  }
  getEvent(id: number): NotificationEvent | null {
    return (
      (this.db.prepare(`SELECT ${eventColumns} FROM alert_events WHERE id=?`).get(id) as
        NotificationEvent | undefined) ?? null
    )
  }
  /** 原子認領同一次查價的全部到期事件；遷移前的事件沒有批次編號，個別處理。 */
  claimMail(now: string): NotificationEvent[] {
    return this.db.transaction(() => {
      const candidate = this.db
        .prepare(
          `SELECT e.id,e.delivery_batch_id AS batch FROM alert_events e JOIN alert_rules r ON r.id=e.rule_id
         WHERE ${activeMailRule} AND ${dueMail}
         AND NOT EXISTS (SELECT 1 FROM alert_events other WHERE other.delivery_batch_id=e.delivery_batch_id
           AND other.status IN ('sent','sending','uncertain')) ORDER BY e.id LIMIT 1`,
        )
        .get(now) as { id: number; batch: string | null } | undefined
      if (!candidate) return []
      return (
        this.db
          .prepare(
            `UPDATE alert_events SET status='sending',attempt_count=attempt_count+1,next_attempt_at=NULL
         WHERE id IN (SELECT e.id FROM alert_events e JOIN alert_rules r ON r.id=e.rule_id
           WHERE ${activeMailRule} AND ${dueMail} AND (e.id=? OR e.delivery_batch_id=?))
         RETURNING ${eventColumns}`,
          )
          .all(now, candidate.id, candidate.batch) as NotificationEvent[]
      ).sort((first, second) => first.id - second.id)
    })()
  }

  /** SMTP 接受後同步更新同封郵件中實際投遞的事件。 */
  markMailSent(ids: number[], now: string): void {
    this.db
      .prepare(
        "UPDATE alert_events SET status='sent',sent_at=?,last_error=NULL,next_attempt_at=NULL WHERE status='sending' AND id IN (SELECT value FROM json_each(?))",
      )
      .run(now, JSON.stringify(ids))
  }

  /** 可確認的失敗才安排重試；若寄送中停用規則，已確認未送出的項目直接取消。 */
  markMailFailure(ids: number[], message: string, uncertain: boolean, next: string | null): void {
    this.db
      .prepare(
        `UPDATE alert_events SET last_error=?,
         status=CASE WHEN ?=1 THEN 'uncertain' WHEN id IN (
           SELECT e.id FROM alert_events e JOIN alert_rules r ON r.id=e.rule_id WHERE ${activeMailRule}
         ) THEN 'failed' ELSE 'cancelled' END,
         next_attempt_at=CASE WHEN id IN (
           SELECT e.id FROM alert_events e JOIN alert_rules r ON r.id=e.rule_id WHERE ${activeMailRule}
         ) THEN ? ELSE NULL END
       WHERE status='sending' AND id IN (SELECT value FROM json_each(?))`,
      )
      .run(message, Number(uncertain), uncertain ? null : next, JSON.stringify(ids))
  }

  /** 重啟時將中斷的 SMTP 嘗試設成待確認，由使用者決定是否再寄。 */
  recoverInterruptedMail(): void {
    this.db
      .prepare(
        "UPDATE alert_events SET status='uncertain', last_error='上次发送时服务中断，请检查收件箱后再决定是否补寄。', next_attempt_at=NULL WHERE status='sending'",
      )
      .run()
  }

  /** 補寄重開同一批仍可寄送的項目；已接受或寄送中的批次不得再次入隊。 */
  retryMail(id: number): void {
    this.db.transaction(() => {
      const event = this.getEvent(id)
      if (!event) throw new AppError('EVENT_NOT_FOUND', '这条通知记录已不存在。', 404)
      const batch = event.deliveryBatchId
      if (
        !['failed', 'uncertain', 'not_configured'].includes(event.status) ||
        (batch &&
          this.db
            .prepare(
              "SELECT 1 FROM alert_events WHERE delivery_batch_id=? AND status IN ('sent','sending') LIMIT 1",
            )
            .get(batch))
      )
        throw new AppError('NOT_RETRYABLE', '这条通知当前无需补寄。', 409)
      const rule = this.getRule(event.ruleId)
      if (!rule?.enabled || rule.product !== event.product)
        throw new AppError('RULE_DISABLED', '对应提醒已停用、删除或更换产品，无法补寄。')
      if (!mailConfigured(this.getPrivateSettings()))
        throw new AppError('MAIL_NOT_CONFIGURED', '请先保存完整的邮件配置。')
      this.db
        .prepare(
          `UPDATE alert_events SET status='cancelled',next_attempt_at=NULL WHERE id IN (
          SELECT e.id FROM alert_events e JOIN alert_rules r ON r.id=e.rule_id
          WHERE (e.id=? OR e.delivery_batch_id=?) AND ${retryableMail} AND NOT (${activeMailRule})
        )`,
        )
        .run(id, batch)
      this.db
        .prepare(
          `UPDATE alert_events SET status='pending',attempt_count=0,last_error=NULL,next_attempt_at=NULL WHERE id IN (
          SELECT e.id FROM alert_events e JOIN alert_rules r ON r.id=e.rule_id
          WHERE (e.id=? OR e.delivery_batch_id=?) AND ${retryableMail} AND ${activeMailRule}
        )`,
        )
        .run(id, batch)
    })()
  }
  close(): void {
    this.db.close()
  }
}
