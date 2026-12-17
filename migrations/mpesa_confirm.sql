-- Per-automation custom confirmation message on M-Pesa payments.
ALTER TABLE mpesa_sessions ADD COLUMN confirm_message TEXT;
ALTER TABLE mpesa_payments ADD COLUMN confirm_message TEXT;
