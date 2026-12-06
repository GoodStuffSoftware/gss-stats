-- Sign-in A/B store (T8 plan, Decision 3). One database for every signin-server port.

CREATE TABLE challenges (
  id TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  purpose TEXT NOT NULL,
  user_id TEXT,
  session_id_hash TEXT,
  rp_id TEXT,
  origin TEXT,
  expires_at INTEGER NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT UNIQUE COLLATE NOCASE,
  email_verified INTEGER NOT NULL DEFAULT 0,
  display_name TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE user_subjects (
  provider TEXT NOT NULL,
  subject TEXT NOT NULL,
  user_id TEXT NOT NULL,
  PRIMARY KEY (provider, subject)
);

CREATE TABLE sessions (
  id_hash TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  last_activity_at INTEGER NOT NULL,
  idle_ms INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  amr TEXT NOT NULL DEFAULT '[]',
  enroll_only INTEGER NOT NULL DEFAULT 0,
  enroll_reason TEXT,
  step_up TEXT,
  revoked_at INTEGER
);

CREATE TABLE passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  rp_id TEXT NOT NULL,
  public_key BLOB NOT NULL,
  sign_count INTEGER NOT NULL DEFAULT 0,
  transports TEXT,
  backup_eligible INTEGER NOT NULL DEFAULT 0,
  backup_state INTEGER NOT NULL DEFAULT 0,
  uv_at_registration INTEGER NOT NULL DEFAULT 0,
  aaguid TEXT,
  label TEXT,
  created_at INTEGER NOT NULL,
  last_used_at INTEGER,
  status TEXT NOT NULL DEFAULT 'active',
  revoked_at INTEGER,
  revoked_by TEXT,
  revoked_reason TEXT
);

CREATE TABLE rate_windows (
  key TEXT PRIMARY KEY,
  count INTEGER NOT NULL,
  reset_at INTEGER NOT NULL
);

CREATE TABLE audit (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  outcome TEXT NOT NULL,
  actor_id TEXT,
  attempted TEXT,
  method TEXT,
  credential_ref TEXT,
  purpose TEXT,
  reason TEXT,
  request_id TEXT,
  at INTEGER NOT NULL
);

CREATE INDEX idx_audit_actor_at ON audit (actor_id, at);
