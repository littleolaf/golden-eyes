/** 檔案功能：SQLite 增量遷移。Store 備份並執行 SQL；第七版在提醒事件保存另一個價種，可從尚存的原報價或同筆事件回填。 */
export const migrations = [
  {
    version: 1,
    sql: `
CREATE TABLE gold_quotes (
  id INTEGER PRIMARY KEY AUTOINCREMENT, product TEXT NOT NULL,
  buy_price_cents INTEGER NOT NULL CHECK(buy_price_cents > 0),
  redeem_price_cents INTEGER NOT NULL CHECK(redeem_price_cents > 0),
  collected_at TEXT NOT NULL, source TEXT NOT NULL CHECK(source IN ('manual','scheduled'))
);
CREATE INDEX quotes_time ON gold_quotes(collected_at, id);
CREATE TABLE alert_rules (
  id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, price_type TEXT NOT NULL,
  condition TEXT NOT NULL, threshold_cents INTEGER, min_cents INTEGER, max_cents INTEGER,
  enabled INTEGER NOT NULL DEFAULT 1, baseline_price_cents INTEGER,
  created_at TEXT NOT NULL, updated_at TEXT NOT NULL, last_triggered_at TEXT, deleted_at TEXT
);
CREATE TABLE alert_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id INTEGER NOT NULL REFERENCES alert_rules(id),
  quote_id INTEGER NOT NULL REFERENCES gold_quotes(id), rule_name TEXT NOT NULL,
  price_type TEXT NOT NULL, condition_label TEXT NOT NULL,
  previous_price_cents INTEGER NOT NULL, price_cents INTEGER NOT NULL,
  collected_at TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt_at TEXT, sent_at TEXT,
  UNIQUE(rule_id, quote_id)
);
CREATE INDEX events_queue ON alert_events(status, next_attempt_at);
CREATE TABLE app_settings (id INTEGER PRIMARY KEY CHECK(id = 1), value TEXT NOT NULL);
CREATE TABLE scheduler_state (
  id INTEGER PRIMARY KEY CHECK(id = 1), next_run_at TEXT, last_attempt_at TEXT,
  last_success_at TEXT, last_error TEXT, last_manual_requested_at TEXT
);
INSERT INTO scheduler_state(id) VALUES(1);
`,
  },
  {
    version: 2,
    sql: `
ALTER TABLE gold_quotes ADD COLUMN regular_price_cents INTEGER CHECK(regular_price_cents > 0);
ALTER TABLE gold_quotes ADD COLUMN high_price_cents INTEGER CHECK(high_price_cents > 0);
ALTER TABLE gold_quotes ADD COLUMN low_price_cents INTEGER CHECK(low_price_cents > 0);
CREATE INDEX quotes_product_time ON gold_quotes(product, collected_at, id);
ALTER TABLE alert_rules ADD COLUMN product TEXT NOT NULL DEFAULT '080020000501' CHECK(product IN ('080020000501','080020000521'));
ALTER TABLE alert_events ADD COLUMN product TEXT NOT NULL DEFAULT '080020000501' CHECK(product IN ('080020000501','080020000521'));
CREATE INDEX rules_product ON alert_rules(product, enabled);
CREATE INDEX events_product ON alert_events(product, id);
CREATE TABLE scheduler_state_v2 (
  product TEXT PRIMARY KEY NOT NULL CHECK(product IN ('080020000501','080020000521')),
  next_run_at TEXT, last_attempt_at TEXT, last_success_at TEXT, last_error TEXT,
  last_manual_requested_at TEXT
);
INSERT INTO scheduler_state_v2 SELECT '080020000501', next_run_at, last_attempt_at, last_success_at, last_error, last_manual_requested_at FROM scheduler_state WHERE id=1;
INSERT INTO scheduler_state_v2(product) VALUES('080020000521');
DROP TABLE scheduler_state;
ALTER TABLE scheduler_state_v2 RENAME TO scheduler_state;
`,
  },
  {
    version: 3,
    sql: `
ALTER TABLE gold_quotes ADD COLUMN observation_spans TEXT NOT NULL DEFAULT '[]';
ALTER TABLE gold_quotes ADD COLUMN break_before INTEGER CHECK(break_before IN (0,1));
ALTER TABLE gold_quotes ADD COLUMN continuity_limit_ms INTEGER NOT NULL DEFAULT 180000 CHECK(continuity_limit_ms > 0);
ALTER TABLE scheduler_state ADD COLUMN continuity_interrupted INTEGER NOT NULL DEFAULT 0 CHECK(continuity_interrupted IN (0,1));
`,
  },
  {
    version: 4,
    sql: `
ALTER TABLE gold_quotes ADD COLUMN active_date TEXT;
ALTER TABLE gold_quotes ADD COLUMN regular_date TEXT;
CREATE TABLE latest_quote_snapshots (
  product TEXT PRIMARY KEY NOT NULL, quote_json TEXT NOT NULL
);
CREATE TABLE ruyi_daily_quotes (
  day TEXT PRIMARY KEY NOT NULL, sample_at TEXT NOT NULL, quote_json TEXT NOT NULL
);
CREATE TABLE accumulation_daily_bars (
  day TEXT NOT NULL, price_type TEXT NOT NULL CHECK(price_type IN ('buy','redeem','regular')),
  open_cents INTEGER NOT NULL CHECK(open_cents > 0), close_cents INTEGER NOT NULL CHECK(close_cents > 0),
  high_cents INTEGER NOT NULL CHECK(high_cents > 0), low_cents INTEGER NOT NULL CHECK(low_cents > 0),
  first_at TEXT NOT NULL, last_at TEXT NOT NULL, sample_count INTEGER NOT NULL CHECK(sample_count > 0),
  high_low_source TEXT NOT NULL CHECK(high_low_source IN ('sample','bank')),
  PRIMARY KEY(day, price_type),
  CHECK(low_cents <= open_cents AND low_cents <= close_cents AND high_cents >= open_cents AND high_cents >= close_cents)
);
CREATE TABLE alert_events_v4 (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id INTEGER NOT NULL REFERENCES alert_rules(id),
  quote_id INTEGER REFERENCES gold_quotes(id) ON DELETE SET NULL, rule_name TEXT NOT NULL,
  price_type TEXT NOT NULL, condition_label TEXT NOT NULL,
  previous_price_cents INTEGER NOT NULL, price_cents INTEGER NOT NULL,
  collected_at TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt_at TEXT, sent_at TEXT,
  product TEXT NOT NULL CHECK(product IN ('080020000501','080020000521')),
  UNIQUE(rule_id, quote_id)
);
INSERT INTO alert_events_v4 SELECT id,rule_id,quote_id,rule_name,price_type,condition_label,previous_price_cents,price_cents,collected_at,created_at,status,attempt_count,last_error,next_attempt_at,sent_at,product FROM alert_events;
DROP TABLE alert_events;
ALTER TABLE alert_events_v4 RENAME TO alert_events;
CREATE INDEX events_queue ON alert_events(status, next_attempt_at);
CREATE INDEX events_product ON alert_events(product, id);
`,
  },
  {
    version: 5,
    sql: `CREATE TABLE IF NOT EXISTS market_archive_state(id INTEGER PRIMARY KEY CHECK(id=1), completed_at TEXT NOT NULL);`,
  },
  {
    version: 6,
    sql: `
ALTER TABLE alert_rules ADD COLUMN mode TEXT NOT NULL DEFAULT 'legacy' CHECK(mode IN ('legacy','trailing','once'));
ALTER TABLE alert_rules ADD COLUMN completed_at TEXT;
CREATE UNIQUE INDEX rules_trailing_direction ON alert_rules(product, price_type) WHERE mode='trailing' AND deleted_at IS NULL;
CREATE TABLE alert_events_v6 (
  id INTEGER PRIMARY KEY AUTOINCREMENT, rule_id INTEGER NOT NULL REFERENCES alert_rules(id),
  quote_id INTEGER REFERENCES gold_quotes(id) ON DELETE SET NULL, rule_name TEXT NOT NULL,
  price_type TEXT NOT NULL, condition_label TEXT NOT NULL,
  previous_price_cents INTEGER NOT NULL, price_cents INTEGER NOT NULL,
  collected_at TEXT NOT NULL, created_at TEXT NOT NULL, status TEXT NOT NULL,
  attempt_count INTEGER NOT NULL DEFAULT 0, last_error TEXT, next_attempt_at TEXT, sent_at TEXT,
  product TEXT NOT NULL CHECK(product IN ('080020000501','080020000521')),
  rule_mode TEXT NOT NULL DEFAULT 'legacy' CHECK(rule_mode IN ('legacy','trailing','once')),
  delivery_batch_id TEXT
);
INSERT INTO alert_events_v6(id,rule_id,quote_id,rule_name,price_type,condition_label,previous_price_cents,
  price_cents,collected_at,created_at,status,attempt_count,last_error,next_attempt_at,sent_at,product)
  SELECT id,rule_id,quote_id,rule_name,price_type,condition_label,previous_price_cents,
  price_cents,collected_at,created_at,status,attempt_count,last_error,next_attempt_at,sent_at,product FROM alert_events;
INSERT INTO sqlite_sequence(name, seq) SELECT 'alert_events_v6', seq FROM sqlite_sequence
  WHERE name='alert_events' AND NOT EXISTS (SELECT 1 FROM sqlite_sequence WHERE name='alert_events_v6');
UPDATE sqlite_sequence SET seq=max(seq,coalesce((SELECT seq FROM sqlite_sequence WHERE name='alert_events'),seq))
  WHERE name='alert_events_v6';
DROP TABLE alert_events;
ALTER TABLE alert_events_v6 RENAME TO alert_events;
CREATE INDEX events_queue ON alert_events(status, next_attempt_at);
CREATE INDEX events_product ON alert_events(product, id);
CREATE INDEX events_delivery_batch ON alert_events(delivery_batch_id) WHERE delivery_batch_id IS NOT NULL;
CREATE UNIQUE INDEX events_legacy_quote ON alert_events(rule_id, quote_id) WHERE rule_mode='legacy';
`,
  },
  {
    version: 7,
    sql: `
ALTER TABLE alert_events ADD COLUMN counterpart_price_cents INTEGER CHECK(counterpart_price_cents > 0);
UPDATE alert_events AS event
SET counterpart_price_cents = coalesce(
  (SELECT CASE event.price_type WHEN 'buy' THEN quote.redeem_price_cents WHEN 'redeem' THEN quote.buy_price_cents END
   FROM gold_quotes AS quote WHERE quote.id=event.quote_id AND quote.product=event.product
   AND event.price_cents=CASE event.price_type WHEN 'buy' THEN quote.buy_price_cents WHEN 'redeem' THEN quote.redeem_price_cents END),
  (SELECT sibling.price_cents FROM alert_events AS sibling
   WHERE sibling.delivery_batch_id=event.delivery_batch_id AND sibling.product=event.product
   AND sibling.collected_at=event.collected_at AND sibling.price_cents>0
   AND sibling.price_type=CASE event.price_type WHEN 'buy' THEN 'redeem' WHEN 'redeem' THEN 'buy' END
   ORDER BY sibling.id LIMIT 1)
);
`,
  },
]
