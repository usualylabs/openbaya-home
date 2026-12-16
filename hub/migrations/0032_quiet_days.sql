-- Do not disturb by day (M10): NULL = the same quiet_from/quiet_to every day. Otherwise JSON
-- {"mode":"weekend"|"each","days":[...7]}, Monday first; each day is ["21:00","07:00"] or null
-- (no quiet time starting that day). A time that runs past midnight belongs to the day it starts.
ALTER TABLE household ADD COLUMN quiet_days TEXT;
