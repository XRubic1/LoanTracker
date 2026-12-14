-- AAA Fuel deductions: who posted them, whether the funds were sent, and whether the team has seen them.

ALTER TABLE public.aaa_payments
  ADD COLUMN IF NOT EXISTS created_by UUID,
  ADD COLUMN IF NOT EXISTS funds_sent_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS deducted_ack_at TIMESTAMPTZ;

-- Set after adding the column so existing rows stay empty (they never raise an alert).
ALTER TABLE public.aaa_payments ALTER COLUMN created_by SET DEFAULT auth.uid();

COMMENT ON COLUMN public.aaa_payments.created_by IS 'User who posted the payment / deduction (empty for older records).';
COMMENT ON COLUMN public.aaa_payments.funds_sent_at IS 'When the team ticked that the funds were sent. NULL = not sent.';
COMMENT ON COLUMN public.aaa_payments.deducted_ack_at IS 'When the team dismissed the "fuel deducted" alert.';
