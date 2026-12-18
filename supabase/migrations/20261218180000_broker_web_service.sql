-- Which brokers work on a website (and which service, for example Triumph), as the team marked it. Needs no login.
-- Empty means "go by the FactorSoft notes"; "none" means not on the web; "web" is a website with no named service.
-- Needs 20261218130000_broker_portfolio.sql first. Safe to run again. Already applied to ClientLoans.
ALTER TABLE public.broker_portfolio ADD COLUMN IF NOT EXISTS web_service TEXT CHECK (web_service IS NULL OR char_length(web_service) BETWEEN 1 AND 40);
NOTIFY pgrst, 'reload schema';
