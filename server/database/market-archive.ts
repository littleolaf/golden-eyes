/**
 * 檔案功能：持久化最新快照、如意金每日首價與積存金日 OHLC，並收縮查詢明細。
 * 主要內容：MarketArchive 的 archive、backfill、prune、read；由 Store 在同一交易內協調。
 * 輸入：驗證後的報價與 UTC 時間；輸出：獨立日歸檔及行情響應。舊資料回填成功並核對後才可收縮。
 * 可調整參數：RUYI_HISTORY_LIMIT 為如意金變價保留數；價格與時間規則見 shared/market.ts。
 */
import type Database from 'better-sqlite3'
import { calendarDay, dayBoundary, historyRange } from '../../shared/dates'
import { inMarketSession, marketPrice, quoteMarketDay } from '../../shared/market'
import {
  PRODUCT_CODE,
  ACCUMULATION_PRODUCT_CODE,
  type DailyBar,
  type GoldQuote,
  type MarketChartQuery,
  type MarketChartResponse,
  type MarketPriceType,
  type ProductCode,
} from '../../shared/types'

export const RUYI_HISTORY_LIMIT = 10
// 回填分批完成讀取後才寫入，避免 SQLite 活躍 iterator 禁止同連線寫入，也限制記憶體用量。
const ARCHIVE_BATCH_SIZE = 1000
export const quoteColumns =
  'id, product, buy_price_cents AS buyPriceCents, redeem_price_cents AS redeemPriceCents, regular_price_cents AS regularPriceCents, high_price_cents AS highPriceCents, low_price_cents AS lowPriceCents, active_date AS activeDate, regular_date AS regularDate, collected_at AS collectedAt, source'
const barColumns =
  'day, price_type AS priceType, open_cents AS openCents, close_cents AS closeCents, high_cents AS highCents, low_cents AS lowCents, first_at AS firstAt, last_at AS lastAt, sample_count AS sampleCount, high_low_source AS highLowSource'
const priceTypes: MarketPriceType[] = ['buy', 'redeem', 'regular']

/** 單一 Store 連線的日歸檔存取；呼叫方負責交易、遷移備份與採集鎖。 */
export class MarketArchive {
  constructor(private readonly db: Database.Database) {}

  /** 結構版本不代表回填已完成；只有驗證標記存在時才允許自動收縮。 */
  isReady(): boolean {
    return (
      !!this.db
        .prepare(
          "SELECT name FROM sqlite_master WHERE type='table' AND name='market_archive_state'",
        )
        .get() && !!this.db.prepare('SELECT id FROM market_archive_state WHERE id=1').get()
    )
  }

  /** 在回填與核對成功的同一交易中封存完成標記，防止熱重載分段升級提前刪除。 */
  markReady(now: string): void {
    this.db.exec(
      'CREATE TABLE IF NOT EXISTS market_archive_state(id INTEGER PRIMARY KEY CHECK(id=1), completed_at TEXT NOT NULL)',
    )
    this.db
      .prepare('INSERT OR REPLACE INTO market_archive_state(id,completed_at) VALUES(1,?)')
      .run(now)
  }

  /** 佇列只比較相鄰價格，保留每段最早一筆；A→B→A 必須留下三次變化。 */
  private normalizeRuyiQueue(): void {
    this.db
      .prepare(
        `WITH ordered AS (SELECT id,buy_price_cents,redeem_price_cents,
      LAG(buy_price_cents) OVER(ORDER BY collected_at,id) AS previous_buy,
      LAG(redeem_price_cents) OVER(ORDER BY collected_at,id) AS previous_redeem
      FROM gold_quotes WHERE product=?) DELETE FROM gold_quotes WHERE id IN
      (SELECT id FROM ordered WHERE buy_price_cents=previous_buy AND redeem_price_cents=previous_redeem)`,
      )
      .run(PRODUCT_CODE)
    const canonical = this.db
      .prepare(
        `SELECT ${quoteColumns} FROM gold_quotes WHERE product=? ORDER BY collected_at DESC,id DESC LIMIT 1`,
      )
      .get(PRODUCT_CODE) as GoldQuote | undefined
    if (canonical) this.snapshot(canonical)
  }

  /** 最新快照不依賴明細外鍵，昨日明細刪除後仍可顯示最後成功報價。 */
  latest(product: ProductCode): GoldQuote | null {
    const row = this.db
      .prepare('SELECT quote_json AS value FROM latest_quote_snapshots WHERE product=?')
      .get(product) as { value: string } | undefined
    return row ? (JSON.parse(row.value) as GoldQuote) : null
  }

  /** 快照保留報價編號與變價時間；如意金每日首價另以本次實際查價時間記錄。 */
  snapshot(quote: GoldQuote): void {
    this.db
      .prepare(
        'INSERT INTO latest_quote_snapshots(product,quote_json) VALUES(?,?) ON CONFLICT(product) DO UPDATE SET quote_json=excluded.quote_json',
      )
      .run(quote.product, JSON.stringify(quote))
  }

  /** 原始查詢日與銀行行情日不符時不建立當日 K 線；三種價格分開歸檔。 */
  archive(quote: GoldQuote): MarketPriceType[] {
    const day = calendarDay(new Date(quote.collectedAt))
    if (quote.product === PRODUCT_CODE) {
      if (new Date(Date.parse(quote.collectedAt) + 8 * 3600000).getUTCHours() < 9) return []
      this.db
        .prepare(
          `INSERT INTO ruyi_daily_quotes(day,sample_at,quote_json) VALUES(?,?,?)
        ON CONFLICT(day) DO UPDATE SET sample_at=excluded.sample_at,quote_json=excluded.quote_json
        WHERE excluded.sample_at < ruyi_daily_quotes.sample_at`,
        )
        .run(day, quote.collectedAt, JSON.stringify(quote))
      return []
    }
    if (!inMarketSession(quote.collectedAt)) return []
    const accepted: MarketPriceType[] = []
    for (const type of priceTypes) {
      const value = marketPrice(quote, type)
      if (value == null || quoteMarketDay(quote, type) !== day) continue
      const bank =
        type === 'buy' &&
        quote.highPriceCents != null &&
        quote.lowPriceCents != null &&
        quote.highPriceCents >= value &&
        quote.lowPriceCents <= value &&
        quote.lowPriceCents > 0
      const high = bank ? quote.highPriceCents! : value
      const low = bank ? quote.lowPriceCents! : value
      this.db
        .prepare(
          `INSERT INTO accumulation_daily_bars(day,price_type,open_cents,close_cents,high_cents,low_cents,first_at,last_at,sample_count,high_low_source)
        VALUES(?,?,?,?,?,?,?,?,1,?) ON CONFLICT(day,price_type) DO UPDATE SET
        open_cents=CASE WHEN excluded.first_at < first_at THEN excluded.open_cents ELSE open_cents END,
        close_cents=CASE WHEN excluded.last_at >= last_at THEN excluded.close_cents ELSE close_cents END,
        high_cents=MAX(high_cents,excluded.high_cents),low_cents=MIN(low_cents,excluded.low_cents),
        first_at=MIN(first_at,excluded.first_at),last_at=MAX(last_at,excluded.last_at),sample_count=sample_count+1,
        high_low_source=CASE WHEN high_low_source='bank' OR excluded.high_low_source='bank' THEN 'bank' ELSE 'sample' END`,
        )
        .run(
          day,
          type,
          value,
          value,
          high,
          low,
          quote.collectedAt,
          quote.collectedAt,
          bank ? 'bank' : 'sample',
        )
      accepted.push(type)
    }
    return accepted
  }

  /** 第四版只執行一次：回放真實報價及如意金已存觀察端點，校對數量後才去除舊重複報價。 */
  backfill(): void {
    // 僅於未驗證的遷移／中斷恢復執行；從完整保留明細重新計數，避免半成品重複累加。
    this.db.exec(
      'DELETE FROM latest_quote_snapshots; DELETE FROM ruyi_daily_quotes; DELETE FROM accumulation_daily_bars;',
    )
    const expected = new Map<MarketPriceType, number>(priceTypes.map((type) => [type, 0]))
    const ruyiDays = new Set<string>()
    const products = new Set<ProductCode>()
    let cursorAt = ''
    let cursorId = 0
    const select = this.db.prepare(
      `SELECT ${quoteColumns}, observation_spans AS spans FROM gold_quotes WHERE collected_at>? OR (collected_at=? AND id>?) ORDER BY collected_at,id LIMIT ?`,
    )
    for (;;) {
      const batch = select.all(cursorAt, cursorAt, cursorId, ARCHIVE_BATCH_SIZE) as (GoldQuote & {
        spans: string
      })[]
      if (!batch.length) break
      for (const record of batch) {
        const { spans, ...quote } = record
        this.snapshot(quote)
        products.add(quote.product)
        if (quote.product === PRODUCT_CODE) {
          const ranges = JSON.parse(spans) as { from: string; to: string }[]
          for (const at of new Set([
            quote.collectedAt,
            ...ranges.flatMap((range) => [range.from, range.to]),
          ])) {
            if (new Date(Date.parse(at) + 8 * 3600000).getUTCHours() >= 9)
              ruyiDays.add(calendarDay(new Date(at)))
            this.archive({ ...quote, collectedAt: at })
          }
        } else for (const type of this.archive(quote)) expected.set(type, expected.get(type)! + 1)
      }
      cursorAt = batch.at(-1)!.collectedAt
      cursorId = batch.at(-1)!.id
    }
    const count = (sql: string) => (this.db.prepare(sql).get() as { count: number }).count
    if (
      count('SELECT COUNT(*) AS count FROM latest_quote_snapshots') !== products.size ||
      count('SELECT COUNT(*) AS count FROM ruyi_daily_quotes') !== ruyiDays.size
    )
      throw new Error('行情归档核对失败，原明细尚未清理。')
    for (const [type, total] of expected) {
      const saved = this.db
        .prepare(
          'SELECT COALESCE(SUM(sample_count),0) AS count FROM accumulation_daily_bars WHERE price_type=?',
        )
        .get(type) as { count: number }
      if (saved.count !== total) throw new Error('日K样本核对失败，原明细尚未清理。')
    }
    // 舊版如意金可能逐次保存同價；先比較完整相鄰序列再保留最近十次變價。
    this.normalizeRuyiQueue()
    if ((this.db.pragma('foreign_key_check') as unknown[]).length)
      throw new Error('行情迁移关联核对失败，已回滚。')
  }

  /** 收縮明細不刪日歸檔或提醒快照；提醒的舊報價外鍵由 SQLite 設為空。 */
  prune(now: string): void {
    // 結構熱更新與資料回填必須分開判定；沒有完整歸檔標記時禁止任何自動刪除。
    if (!this.isReady()) return
    this.normalizeRuyiQueue()
    this.db
      .prepare(
        `DELETE FROM gold_quotes WHERE product=? AND id NOT IN (SELECT id FROM gold_quotes WHERE product=? ORDER BY collected_at DESC,id DESC LIMIT ?)`,
      )
      .run(PRODUCT_CODE, PRODUCT_CODE, RUYI_HISTORY_LIMIT)
    this.db
      .prepare('DELETE FROM gold_quotes WHERE product=? AND collected_at<?')
      .run(ACCUMULATION_PRODUCT_CODE, dayBoundary(calendarDay(new Date(now))))
  }

  /** 日 K 完整讀取，不使用分鐘採樣；分時只讀當天 09:00—23:00 的原始查詢，各口徑在前端分別驗證行情日。 */
  read(query: MarketChartQuery, now: string): MarketChartResponse {
    const day = calendarDay(new Date(now))
    const latest = this.latest(query.product)
    const base: MarketChartResponse = {
      ...query,
      day,
      latest,
      rows: [],
      bars: [],
      chart: { gaps: [], observations: [] },
      observedUntil: null,
    }
    const monitor = this.db
      .prepare('SELECT last_success_at AS at FROM scheduler_state WHERE product=?')
      .get(query.product) as { at: string | null }
    base.observedUntil = monitor.at
    if (query.product === PRODUCT_CODE) {
      base.mode = 'daily'
      const range = historyRange(query.range, new Date(now))
      base.rows = (
        this.db
          .prepare(
            'SELECT quote_json AS value FROM ruyi_daily_quotes WHERE day>=? AND day<=? ORDER BY day',
          )
          .all(range.from, range.to) as { value: string }[]
      ).map((row) => JSON.parse(row.value) as GoldQuote)
    } else {
      base.bars = this.db
        .prepare(`SELECT ${barColumns} FROM accumulation_daily_bars ORDER BY day,price_type`)
        .all() as DailyBar[]
      if (query.mode === 'intraday') {
        const records = this.db
          .prepare(
            `SELECT ${quoteColumns}, break_before AS breakBefore, continuity_limit_ms AS continuityLimitMs FROM gold_quotes WHERE product=? AND collected_at>=? AND collected_at<? ORDER BY collected_at,id`,
          )
          .all(
            query.product,
            dayBoundary(day),
            new Date(Date.parse(dayBoundary(day)) + 86400000).toISOString(),
          ) as (GoldQuote & { breakBefore: number | null; continuityLimitMs: number })[]
        // 保留各價格口徑的查詢時間；前端以各自所屬日決定實價或空點，避免一種過期行情遮掉另一種有效行情。
        base.rows = records.filter((row) => inMarketSession(row.collectedAt))
        for (let index = 1; index < base.rows.length; index++) {
          const left = base.rows[index - 1]!
          const right = base.rows[index]! as GoldQuote & {
            breakBefore: number | null
            continuityLimitMs: number
          }
          if (
            right.breakBefore === 1 ||
            Date.parse(right.collectedAt) - Date.parse(left.collectedAt) > right.continuityLimitMs
          )
            base.chart.gaps.push({ from: left.collectedAt, to: right.collectedAt })
        }
        // 回應不暴露僅供服務端判斷斷點的欄位。
        base.rows = base.rows.map((row) => {
          const {
            breakBefore: _break,
            continuityLimitMs: _limit,
            ...quote
          } = row as GoldQuote & { breakBefore: number | null; continuityLimitMs: number }
          return quote
        })
      }
    }
    return base
  }

  /** 統計保留的日期數，積存金三個價格口徑同一天只計一次。 */
  count(product: ProductCode): number {
    const table = product === PRODUCT_CODE ? 'ruyi_daily_quotes' : 'accumulation_daily_bars'
    return (
      this.db.prepare(`SELECT COUNT(DISTINCT day) AS count FROM ${table}`).get() as {
        count: number
      }
    ).count
  }
}
