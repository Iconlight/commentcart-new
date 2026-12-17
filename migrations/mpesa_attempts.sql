-- Preserve the per-request merchant reference so a delayed prompt can be
-- matched to the exact FewChat attempt shown on the handset.
ALTER TABLE mpesa_payments ADD COLUMN account_reference TEXT;
CREATE INDEX IF NOT EXISTS mpesa_payments_pending_by_lead
  ON mpesa_payments (lead_id, status, amount, product_name, created_at DESC);
