CREATE TABLE IF NOT EXISTS facts (
  receiptId TEXT PRIMARY KEY,
  requestId TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL,
  providerPubkey TEXT NOT NULL DEFAULT '',
  client TEXT NOT NULL DEFAULT '',
  evaluator TEXT NOT NULL DEFAULT '',
  outcome TEXT NOT NULL,
  amount TEXT NOT NULL DEFAULT '0',
  coinId TEXT NOT NULL DEFAULT '',
  jobType TEXT,
  settledAt INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_facts_provider ON facts (provider, settledAt DESC);
CREATE INDEX IF NOT EXISTS idx_facts_settledAt ON facts (settledAt DESC);
