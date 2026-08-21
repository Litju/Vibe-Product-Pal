-- Gate 4B durable binding between an authenticated Eve session and one VPP project.
-- This is separate from the Better Auth session tables: the Eve runtime session
-- is not itself an authentication credential and must remain project-scoped.

CREATE TABLE IF NOT EXISTS vpp_eve_session_bindings (
  eve_session_id text PRIMARY KEY,
  project_id text NOT NULL REFERENCES vpp_projects (project_id) ON DELETE CASCADE,
  principal_subject text NOT NULL,
  arena text NOT NULL CHECK (arena IN ('Brainstorm', 'System', 'Design', 'Product', 'Export')),
  expected_working_revision integer NOT NULL CHECK (expected_working_revision >= 0),
  message_id text NOT NULL,
  bound_at timestamptz NOT NULL,
  updated_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS vpp_eve_session_bindings_principal_idx
  ON vpp_eve_session_bindings (principal_subject);

CREATE INDEX IF NOT EXISTS vpp_eve_session_bindings_project_idx
  ON vpp_eve_session_bindings (project_id);
