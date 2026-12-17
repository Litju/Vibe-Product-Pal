-- Durable daily Product Pal admission counters. Deliberately independent of
-- projects so project deletion cannot reset account usage.
CREATE TABLE IF NOT EXISTS vpp_product_pal_daily_admissions (
  principal_subject text PRIMARY KEY,
  usage_day date NOT NULL,
  admitted_count integer NOT NULL CHECK (admitted_count >= 0)
);