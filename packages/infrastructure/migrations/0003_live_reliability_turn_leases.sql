-- Live reliability: durable Product Pal one-writer leases.
-- Eve sessions are runtime generations; a replacement session gets a new id.

CREATE TABLE IF NOT EXISTS vpp_product_pal_turn_leases (
  turn_id text NOT NULL,
  project_id text NOT NULL REFERENCES vpp_projects (project_id) ON DELETE CASCADE,
  principal_subject text NOT NULL,
  arena text NOT NULL CHECK (arena IN ('Brainstorm', 'System', 'Design', 'Product', 'Export')),
  expected_working_revision integer NOT NULL CHECK (expected_working_revision >= 0),
  eve_session_id text NOT NULL,
  status text NOT NULL CHECK (status IN ('active', 'completed', 'cancelled', 'failed')),
  started_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL,
  PRIMARY KEY (project_id, turn_id)
);

CREATE UNIQUE INDEX IF NOT EXISTS vpp_product_pal_one_active_turn_idx
  ON vpp_product_pal_turn_leases (project_id)
  WHERE status = 'active';

CREATE INDEX IF NOT EXISTS vpp_product_pal_turn_session_idx
  ON vpp_product_pal_turn_leases (eve_session_id, status);
