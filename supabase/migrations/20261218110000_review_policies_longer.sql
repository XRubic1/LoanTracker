-- AI policies are written as documents with subtitles and several rules, so their text may be longer. Safe to run again.
ALTER TABLE public.review_policies DROP CONSTRAINT IF EXISTS review_policies_rule_check;
ALTER TABLE public.review_policies ADD CONSTRAINT review_policies_rule_check CHECK (char_length(rule) BETWEEN 1 AND 12000);
