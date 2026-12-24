-- M16 Money: whether a purchase with a return date went back or was kept, and the family's
-- "always offer" / "never offer" choices for a shop's usual items.
ALTER TABLE money_txn ADD COLUMN return_state TEXT;
CREATE TABLE money_item_pref (
  household_id   TEXT NOT NULL REFERENCES household(id) ON DELETE CASCADE,
  payee_id       TEXT NOT NULL REFERENCES money_payee(id) ON DELETE CASCADE,
  item_key       TEXT NOT NULL,
  choice         TEXT NOT NULL CHECK (choice IN ('always','never')),
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (household_id, payee_id, item_key)
);
