-- Receipts of deleted entries, kept so Undo brings them back with the entry. Housekeeping removes
-- them for good together with the entry's last version.
CREATE TABLE money_receipt_kept (
  id            TEXT PRIMARY KEY,
  household_id  TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  txn_id        TEXT NOT NULL,
  mime          TEXT NOT NULL,
  size          INTEGER NOT NULL,
  data          BLOB NOT NULL,
  created_at    TEXT NOT NULL
);
CREATE INDEX money_receipt_kept_txn ON money_receipt_kept (txn_id);
CREATE INDEX money_receipt_kept_household ON money_receipt_kept (household_id);

-- Amounts typed in the year grid by a family with a pay day were saved from the 1st, where their
-- budget never looks: each month's lines start on that month's pay day.
UPDATE OR IGNORE money_budget SET start = (
    SELECT substr(money_budget.start, 1, 8) || printf('%02d', min(s.pay_day,
             CAST(strftime('%d', substr(money_budget.start, 1, 7) || '-01', '+1 month', '-1 day') AS INTEGER)))
      FROM money_settings s WHERE s.household_id = money_budget.household_id)
 WHERE period_kind = 'month' AND start LIKE '%-01'
   AND EXISTS (SELECT 1 FROM money_settings s WHERE s.household_id = money_budget.household_id AND s.pay_day > 1);
