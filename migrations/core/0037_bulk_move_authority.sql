-- A job and its receipts are portable. Authorization to run it is local to the installation.
CREATE TABLE chest_bulk_move_authority (
  job_id TEXT PRIMARY KEY REFERENCES chest_records(id) ON DELETE CASCADE,
  operator_id TEXT NOT NULL REFERENCES oa_operators(id) ON DELETE CASCADE,
  operator_version INTEGER NOT NULL
);
