-- Returns, warranties and goals are a handful of entries among tens of thousands: find them
-- without reading the rest (the ten-year soak test).
CREATE INDEX money_txn_goal ON money_txn (household_id, goal_id) WHERE goal_id IS NOT NULL;
CREATE INDEX money_txn_return ON money_txn (household_id, return_by) WHERE return_by IS NOT NULL;
CREATE INDEX money_txn_warranty ON money_txn (household_id, warranty_until) WHERE warranty_until IS NOT NULL;
