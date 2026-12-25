-- Finding an account's last round-up move read every entry ever made: about 50,000 rows each time
-- Money's home opened after ten years. This index holds only the round-up moves.
CREATE INDEX money_txn_roundup ON money_txn (household_id, account_id, created_at) WHERE source = 'roundup';
