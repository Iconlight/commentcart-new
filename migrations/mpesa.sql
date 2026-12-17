-- M-Pesa Daraja STK Push sessions & payment tracking.
CREATE TABLE IF NOT EXISTS mpesa_sessions (
  lead_id TEXT PRIMARY KEY,
  amount INTEGER NOT NULL,
  product_name TEXT NOT NULL,
  product_link TEXT NOT NULL,
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS mpesa_payments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  lead_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  amount INTEGER NOT NULL,
  product_name TEXT NOT NULL,
  product_link TEXT NOT NULL,
  checkout_request_id TEXT UNIQUE,
  merchant_request_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  receipt TEXT,
  result_desc TEXT,
  created_at INTEGER NOT NULL,
  paid_at INTEGER
);
CREATE INDEX IF NOT EXISTS mpesa_payments_by_lead ON mpesa_payments (lead_id, created_at);
