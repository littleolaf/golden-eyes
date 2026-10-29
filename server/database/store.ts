/** 文件功能：五张表的数据访问层；事务同步报价、连续采集区间、事件与起点；图表空档在采样前识别，输出不含邮件密码。 */
import Database from 'better-sqlite3'
import { mkdirSync, statSync } from 'node:fs'
import { dirname } from 'node:path'
import { migrations } from './migrations'
import { AppError } from '../services/errors'
import { monitoredPrice, shouldNotify } from '../services/alert-engine'
import { ruleConditionLabel } from '../../shared/format'
import { dayBoundary } from '../../shared/dates'
import {
  continuityLimit,
  extendObservations,
  observationRanges,
  observationGaps,
  clipObservation,
  type ObservationRecord,
  type RecordedGap,
} from '../utils/chart-history'
import {
  PRODUCT_CODE,
  PRODUCTS,
  type ProductCode,
  type AlertRule,
  type AppSettings,
  type CollectedQuote,
  type GoldQuote,
  type HistoryQuery,
  type HistoryResponse,
  type HistoryChartData,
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

export type PrivateSettings = Omit<AppSettings, 'smtpPasswordConfigured'> & { smtpPassword: string }
type StoredRule = AlertRule & { baselinePriceCents: number | null }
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
const quoteColumns =
  'id, product, buy_price_cents AS buyPriceCents, redeem_price_cents AS redeemPriceCents, regular_price_cents AS regularPriceCents, high_price_cents AS highPriceCents, low_price_cents AS lowPriceCents, collected_at AS collectedAt, source'
const observationColumns =
  'id, collected_at AS collectedAt, observation_spans AS observationSpans, break_before AS breakBefore, continuity_limit_ms AS continuityLimitMs'
const ruleColumns =
  'id, product, name, price_type AS priceType, condition, enabled, threshold_cents AS thresholdCents, min_cents AS minCents, max_cents AS maxCents, baseline_price_cents AS baselinePriceCents, created_at AS createdAt, updated_at AS updatedAt, last_triggered_at AS lastTriggeredAt'
const eventColumns =
  'id, product, rule_id AS ruleId, quote_id AS quoteId, rule_name AS ruleName, price_type AS priceType, condition_label AS conditionLabel, previous_price_cents AS previousPriceCents, price_cents AS priceCents, collected_at AS collectedAt, created_at AS createdAt, status, attempt_count AS attemptCount, last_error AS lastError, next_attempt_at AS nextAttemptAt, sent_at AS sentAt'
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
}
export function mailConfigured(settings: PrivateSettings): boolean {
  return !!(
    settings.smtpHost &&
    settings.fromAddress &&
    settings.recipientAddress &&
    ((!settings.smtpUser && !settings.smtpPassword) || (settings.smtpUser && settings.smtpPassword))
  )
}
function publicRule(row: RuleRow): AlertRule {
  const { baselinePriceCents: _baseline, thresholdCents, minCents, maxCents, ...rest } = row
  return {
    ...rest,
    enabled: !!row.enabled,
    ...(thresholdCents === null ? {} : { thresholdCents }),
    ...(minCents === null ? {} : { minCents }),
    ...(maxCents === null ? {} : { maxCents }),
  }
}

/** 单进程共享连接；WAL 和繁忙等待降低读写冲突，迁移失败时不产生部分升级。 */
export class Store {
  private readonly db: Database.Database
  constructor(path: string) {
    if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true })
    this.db = new Database(path)
    this.db.pragma('journal_mode = WAL')
    this.db.pragma('foreign_keys = ON')
    this.db.pragma('busy_timeout = 5000')
    const version = this.db.pragma('user_version', { simple: true }) as number
    if (version > migrations.at(-1)!.version) {
      this.db.close()
      throw new Error('数据库版本较新，请使用对应版本的黄金眼。')
    }
    for (const migration of migrations.filter((item) => item.version > version)) {
      this.db.transaction(() => {
        this.db.exec(migration.sql)
        this.db.pragma(`user_version = ${migration.version}`)
      })()
    }
    this.db
      .prepare('INSERT OR IGNORE INTO app_settings(id, value) VALUES(1, ?)')
      .run(JSON.stringify(defaults))
    // 共享连接随服务重新初始化时另起采集区间，短时间重启也不能跨越旧进程的停采段。
    this.db.prepare('UPDATE scheduler_state SET continuity_interrupted=1').run()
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
    const { smtpPassword, ...settings } = this.getPrivateSettings()
    return { ...settings, smtpPasswordConfigured: !!smtpPassword }
  }
  /** 留空保留密码，明确清除才删除；频率或开关变更时持久化下次执行时间。 */
  updateSettings(input: SettingsInput, now: string): AppSettings {
    return this.db.transaction(() => {
      const previous = this.getPrivateSettings()
      const { smtpPassword, clearSmtpPassword, ...fields } = input
      const next = { ...previous, ...fields }
      if (clearSmtpPassword) next.smtpPassword = ''
      else if (smtpPassword) next.smtpPassword = smtpPassword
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
  latestQuote(product: ProductCode = PRODUCT_CODE): GoldQuote | null {
    return (
      (this.db
        .prepare(`SELECT ${quoteColumns} FROM gold_quotes WHERE product=? ORDER BY id DESC LIMIT 1`)
        .get(product) as GoldQuote | undefined) ?? null
    )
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
  /** 条件变更和重新启用建立新起点；修改名称保留起点；停用保留历史并取消待发送任务。 */
  saveRule(input: RuleInput, now: string, id?: number): AlertRule {
    return this.db.transaction(() => {
      const old = id
        ? (this.db
            .prepare(`SELECT ${ruleColumns} FROM alert_rules WHERE id=? AND deleted_at IS NULL`)
            .get(id) as RuleRow | undefined)
        : undefined
      if (id && !old) throw new AppError('RULE_NOT_FOUND', '这条提醒已不存在。', 404)
      const reset =
        !old ||
        (!old.enabled && input.enabled) ||
        old.product !== input.product ||
        old.priceType !== input.priceType ||
        old.condition !== input.condition ||
        old.thresholdCents !== (input.thresholdCents ?? null) ||
        old.minCents !== (input.minCents ?? null) ||
        old.maxCents !== (input.maxCents ?? null)
      const latest = this.latestQuote(input.product)
      const baseline = reset
        ? latest
          ? monitoredPrice(latest, input.priceType)
          : null
        : old!.baselinePriceCents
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
              'INSERT INTO alert_rules(product,name,price_type,condition,threshold_cents,min_cents,max_cents,enabled,baseline_price_cents,updated_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            )
            .run(...values, now).lastInsertRowid,
        )
      if (!input.enabled || (old && old.product !== input.product)) this.cancelUnsent(target!)
      return this.getRule(target!)!
    })()
  }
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
  /** 如意金只新增变价记录，同价时压缩保存观察区间；积存金逐次保存并标记空档，提醒语义保持不变。 */
  commitQuote(
    prices: CollectedQuote,
    source: QuoteSource,
    now: string,
    product: ProductCode = PRODUCT_CODE,
  ): GoldQuote {
    return this.db.transaction(() => {
      const previous = this.latestQuote(product)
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
        previous &&
        previous.buyPriceCents === prices.buyPriceCents &&
        previous.redeemPriceCents === prices.redeemPriceCents
      const quoteId = unchanged
        ? previous.id
        : Number(
            this.db
              .prepare(
                'INSERT INTO gold_quotes(product,buy_price_cents,redeem_price_cents,regular_price_cents,high_price_cents,low_price_cents,collected_at,source,observation_spans,break_before,continuity_limit_ms) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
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
              ).lastInsertRowid,
          )
      if (unchanged) {
        const ranges = extendObservations(
          this.quoteObservations(quoteId),
          now,
          monitor.lastSuccessAt,
          connected,
        )
        this.db
          .prepare('UPDATE gold_quotes SET observation_spans=? WHERE id=?')
          .run(JSON.stringify(ranges), quoteId)
      }
      const rules = this.db
        .prepare(
          `SELECT ${ruleColumns} FROM alert_rules WHERE product=? AND enabled=1 AND deleted_at IS NULL`,
        )
        .all(product) as RuleRow[]
      for (const row of rules) {
        const rule = publicRule(row)
        const price = monitoredPrice(prices, rule.priceType)
        if (shouldNotify(rule, row.baselinePriceCents, price)) {
          this.db
            .prepare(
              'INSERT INTO alert_events(product,rule_id,quote_id,rule_name,price_type,condition_label,previous_price_cents,price_cents,collected_at,created_at,status) VALUES(?,?,?,?,?,?,?,?,?,?,?)',
            )
            .run(
              product,
              rule.id,
              quoteId,
              rule.name,
              rule.priceType,
              ruleConditionLabel(rule),
              row.baselinePriceCents!,
              price,
              now,
              now,
              mailConfigured(settings) ? 'pending' : 'not_configured',
            )
          this.db.prepare('UPDATE alert_rules SET last_triggered_at=? WHERE id=?').run(now, rule.id)
        }
        this.db
          .prepare('UPDATE alert_rules SET baseline_price_cents=? WHERE id=?')
          .run(price, rule.id)
      }
      const next = settings.monitoringEnabled
        ? new Date(Date.parse(now) + settings.collectionIntervalMinutes * 60000).toISOString()
        : null
      this.db
        .prepare(
          'UPDATE scheduler_state SET last_success_at=?, last_error=NULL, next_run_at=?, continuity_interrupted=0 WHERE product=?',
        )
        .run(now, next, product)
      return this.latestQuote(product)!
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
  private historyFilter(query: HistoryQuery): { where: string; params: Record<string, string> } {
    const filters: string[] = ['q.product = @product']
    const params: Record<string, string> = { product: query.product }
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
        'NOT EXISTS (SELECT 1 FROM gold_quotes p WHERE p.id=(SELECT MAX(id) FROM gold_quotes WHERE product=q.product AND id<q.id) AND p.buy_price_cents=q.buy_price_cents AND p.redeem_price_cents=q.redeem_price_cents AND p.regular_price_cents IS q.regular_price_cents)',
      )
    return { where: filters.length ? `WHERE ${filters.join(' AND ')}` : '', params }
  }
  private quoteObservations(id: number): ObservationRecord {
    return this.db
      .prepare(`SELECT ${observationColumns} FROM gold_quotes WHERE id=?`)
      .get(id) as ObservationRecord
  }
  /** 积存金在 SQLite 内比较相邻原始采集；如意金比较压缩区间，均不受变价筛选与采样影响。 */
  private chartGaps(query: HistoryQuery, anchor?: GoldQuote): RecordedGap[] {
    const { where, params } = this.historyFilter({ ...query, onlyChanged: false })
    if (query.product === PRODUCT_CODE) {
      const records = this.db
        .prepare(
          `SELECT ${observationColumns} FROM gold_quotes q ${where}${anchor ? ' OR q.id=@anchor' : ''} ORDER BY collected_at,id`,
        )
        .iterate(anchor ? { ...params, anchor: anchor.id } : params) as Iterable<ObservationRecord>
      return observationGaps(records)
    }
    return this.db
      .prepare(
        `WITH sequence AS (SELECT id, collected_at, break_before, continuity_limit_ms, LAG(id) OVER(ORDER BY collected_at,id) AS previous_id, LAG(collected_at) OVER(ORDER BY collected_at,id) AS previous_at FROM gold_quotes q ${where}) SELECT previous_id AS leftQuoteId, id AS rightQuoteId, previous_at AS "from", collected_at AS "to" FROM sequence WHERE previous_id IS NOT NULL AND collected_at > previous_at AND (break_before=1 OR ROUND((julianday(collected_at)-julianday(previous_at))*86400000)>continuity_limit_ms)`,
      )
      .all(params) as RecordedGap[]
  }
  /** 表格分页；图表先识别原始空档，再保留时间桶首末、双价格极值与空档两端，避免跨停采连接。 */
  history(query: HistoryQuery): HistoryResponse {
    const { where, params } = this.historyFilter(query)
    const total = (
      this.db.prepare(`SELECT COUNT(*) AS total FROM gold_quotes q ${where}`).get(params) as {
        total: number
      }
    ).total
    const observedUntil = this.getMonitor(query.product).lastSuccessAt
    const anchor =
      query.view === 'chart' &&
      query.product === PRODUCT_CODE &&
      query.from &&
      (total || (observedUntil && observedUntil >= query.from))
        ? (this.db
            .prepare(
              `SELECT ${quoteColumns} FROM gold_quotes WHERE product=? AND collected_at<? ORDER BY collected_at DESC,id DESC LIMIT 1`,
            )
            .get(query.product, query.from) as GoldQuote | undefined)
        : undefined
    const gaps =
      query.view === 'chart'
        ? this.chartGaps(query, anchor).filter(
            (gap) => !!clipObservation(gap, query.from, query.to),
          )
        : []
    let rows: GoldQuote[]
    if (query.view === 'chart' && total > 1200) {
      const ids = this.db
        .prepare(
          `WITH bounds AS (
            SELECT MIN(julianday(q.collected_at)) AS start_day,
                   MAX(julianday(q.collected_at)) AS end_day
            FROM gold_quotes q ${where}
          ), scoped AS (
            SELECT q.*,
                   CAST((julianday(q.collected_at) - bounds.start_day) * 200 /
                     MAX(0.000001, bounds.end_day - bounds.start_day) AS INTEGER) AS bucket
            FROM gold_quotes q CROSS JOIN bounds ${where}
          ), ranked AS (
            SELECT id,
                   ROW_NUMBER() OVER(PARTITION BY bucket ORDER BY id) AS first_rank,
                   ROW_NUMBER() OVER(PARTITION BY bucket ORDER BY id DESC) AS last_rank,
                   ROW_NUMBER() OVER(PARTITION BY bucket ORDER BY buy_price_cents,id) AS buy_min_rank,
                   ROW_NUMBER() OVER(PARTITION BY bucket ORDER BY buy_price_cents DESC,id) AS buy_max_rank,
                   ROW_NUMBER() OVER(PARTITION BY bucket ORDER BY redeem_price_cents,id) AS redeem_min_rank,
                   ROW_NUMBER() OVER(PARTITION BY bucket ORDER BY redeem_price_cents DESC,id) AS redeem_max_rank
            FROM scoped
          )
          SELECT id FROM ranked
          WHERE first_rank=1 OR last_rank=1 OR buy_min_rank=1 OR buy_max_rank=1
             OR redeem_min_rank=1 OR redeem_max_rank=1`,
        )
        .all(params) as { id: number }[]
      rows = ids.length
        ? (this.db
            .prepare(
              `SELECT ${quoteColumns} FROM gold_quotes WHERE id IN (${ids.map(() => '?').join(',')}) ORDER BY collected_at,id`,
            )
            .all(...ids.map((row) => row.id)) as GoldQuote[])
        : []
    } else if (query.view === 'chart')
      rows = this.db
        .prepare(`SELECT ${quoteColumns} FROM gold_quotes q ${where} ORDER BY collected_at,id`)
        .all(params) as GoldQuote[]
    else
      rows = this.db
        .prepare(
          `SELECT ${quoteColumns} FROM gold_quotes q ${where} ORDER BY collected_at DESC,id DESC LIMIT @limit OFFSET @offset`,
        )
        .all({
          ...params,
          limit: query.pageSize,
          offset: (query.page - 1) * query.pageSize,
        }) as GoldQuote[]
    let chart: HistoryChartData | undefined
    if (query.view === 'chart') {
      if (anchor) rows.unshift(anchor)
      // 采样或只看变价可能略过空档边缘；额外保留这些真实报价，不改变表格、总条数及导出。
      const visibleIds = new Set(rows.map((row) => row.id))
      const endpointIds = new Set(gaps.flatMap((gap) => [gap.leftQuoteId, gap.rightQuoteId]))
      const getQuote = this.db.prepare(`SELECT ${quoteColumns} FROM gold_quotes WHERE id=?`)
      for (const id of endpointIds)
        if (!visibleIds.has(id)) {
          const row = getQuote.get(id) as GoldQuote
          rows.push(row)
          visibleIds.add(id)
        }
      rows.sort((a, b) => a.collectedAt.localeCompare(b.collectedAt) || a.id - b.id)
      chart = {
        gaps: gaps.flatMap((gap) => {
          const clipped = clipObservation(gap, query.from, query.to)
          return clipped && clipped.to > clipped.from ? [clipped] : []
        }),
        observations:
          query.product === PRODUCT_CODE
            ? rows.flatMap((row) =>
                observationRanges(this.quoteObservations(row.id)).flatMap((range) => {
                  const clipped = clipObservation(range, query.from, query.to)
                  return clipped ? [{ quoteId: row.id, ...clipped }] : []
                }),
              )
            : [],
      }
      // 范围之前的旧起点必须有实际观察信息覆盖当前范围，不能仅凭最后成功时间向前补线。
      if (anchor && !chart.observations.some((range) => range.quoteId === anchor.id))
        rows = rows.filter((row) => row.id !== anchor.id)
    }
    return {
      product: query.product,
      rows,
      total,
      page: query.page,
      pageSize: query.pageSize,
      from: query.from,
      to: query.to,
      observedUntil,
      ...(chart ? { chart } : {}),
    }
  }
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
      notificationCount: (
        this.db.prepare('SELECT COUNT(*) AS count FROM alert_events').get() as { count: number }
      ).count,
      products,
      checkedAt: new Date().toISOString(),
    }
  }
  /** 保留最新报价及观察区间跨越清理日期的记录；提醒关联仍须先满足已结束记录清理条件。 */
  private cleanupScope(input: HistoryCleanupFilter) {
    const params = {
      before: dayBoundary(input.before),
      product: input.product,
      includeEvents: Number(input.includeCompletedNotifications),
      latestFirst: this.latestQuote(PRODUCTS[0].code)?.id ?? -1,
      latestSecond: this.latestQuote(PRODUCTS[1].code)?.id ?? -1,
    }
    const productClause = input.product === 'all' ? '' : ' AND q.product=@product'
    const eventClause = input.product === 'all' ? '' : ' AND e.product=@product'
    const older = `q.collected_at < @before${productClause}`
    const completed = `e.created_at < @before AND e.status IN ('sent','cancelled')${eventClause}`
    // quote_id 为非空字段；一次构造保留编号，避免每一条旧报价重复扫描通知表。
    const removable = `${older} AND COALESCE(json_extract(q.observation_spans, '$[#-1].to'), q.collected_at) < @before AND q.id NOT IN (@latestFirst,@latestSecond) AND q.id NOT IN (SELECT e.quote_id FROM alert_events e WHERE NOT (@includeEvents=1 AND ${completed}))`
    return { params, older, completed, removable }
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
  /** 原子认领一条到期任务；已停用或删除的规则不会继续发送。 */
  claimMail(now: string): NotificationEvent | null {
    return this.db.transaction(() => {
      const row = this.db
        .prepare(
          "SELECT e.id FROM alert_events e JOIN alert_rules r ON r.id=e.rule_id WHERE r.enabled=1 AND r.deleted_at IS NULL AND r.product=e.product AND (e.status='pending' OR (e.status='failed' AND e.next_attempt_at IS NOT NULL AND e.next_attempt_at<=?)) ORDER BY e.id LIMIT 1",
        )
        .get(now) as { id: number } | undefined
      if (!row) return null
      this.db
        .prepare(
          "UPDATE alert_events SET status='sending', attempt_count=attempt_count+1, next_attempt_at=NULL WHERE id=?",
        )
        .run(row.id)
      return this.getEvent(row.id)
    })()
  }
  markMailSent(id: number, now: string): void {
    this.db
      .prepare(
        "UPDATE alert_events SET status='sent', sent_at=?, last_error=NULL, next_attempt_at=NULL WHERE id=? AND status='sending'",
      )
      .run(now, id)
  }
  markMailFailure(id: number, message: string, uncertain: boolean, next: string | null): void {
    this.db
      .prepare(
        "UPDATE alert_events SET status=?, last_error=?, next_attempt_at=? WHERE id=? AND status='sending'",
      )
      .run(uncertain ? 'uncertain' : 'failed', message, next, id)
  }
  recoverInterruptedMail(): void {
    this.db
      .prepare(
        "UPDATE alert_events SET status='uncertain', last_error='上次发送时服务中断，请检查收件箱后再决定是否补寄。', next_attempt_at=NULL WHERE status='sending'",
      )
      .run()
  }
  /** 手动补寄开启新一轮尝试；不对已发送事件提供重复发送入口。 */
  retryMail(id: number): void {
    const event = this.getEvent(id)
    if (!event) throw new AppError('EVENT_NOT_FOUND', '这条通知记录已不存在。', 404)
    if (!['failed', 'uncertain', 'not_configured'].includes(event.status))
      throw new AppError('NOT_RETRYABLE', '这条通知当前无需补寄。', 409)
    const rule = this.getRule(event.ruleId)
    if (!rule?.enabled || rule.product !== event.product)
      throw new AppError('RULE_DISABLED', '对应提醒已停用、删除或更换产品，无法补寄。')
    if (!mailConfigured(this.getPrivateSettings()))
      throw new AppError('MAIL_NOT_CONFIGURED', '请先保存完整的邮件配置。')
    this.db
      .prepare(
        "UPDATE alert_events SET status='pending', attempt_count=0, last_error=NULL, next_attempt_at=NULL WHERE id=?",
      )
      .run(id)
  }
  close(): void {
    this.db.close()
  }
}
