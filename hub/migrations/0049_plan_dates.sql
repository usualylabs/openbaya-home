-- Plan periods the family chose dates for, instead of pay day to pay day:
-- [{"id":"…","start":"YYYY-MM-DD","end":"YYYY-MM-DD","was":"the start of the period it replaced"}]
ALTER TABLE money_settings ADD COLUMN plan_dates TEXT;
