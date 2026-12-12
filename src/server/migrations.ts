// Migrations appliquées dans l'ordre au démarrage. Une migration publiée ne se modifie plus :
// tout changement de schéma passe par une nouvelle entrée en fin de liste.

export const MIGRATIONS: ReadonlyArray<{ id: string; sql: string }> = [
  {
    id: '001_init',
    sql: `
CREATE TABLE users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  password_hash TEXT,
  role TEXT NOT NULL CHECK (role IN ('admin', 'tech')),
  status TEXT NOT NULL CHECK (status IN ('active', 'pending', 'disabled')),
  locale TEXT NOT NULL DEFAULT 'fr',
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at INTEGER NOT NULL,
  last_seen_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL
) STRICT;
CREATE INDEX sessions_user ON sessions(user_id);

CREATE TABLE auth_tokens (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('reset', 'invite')),
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  used_at INTEGER
) STRICT;
CREATE INDEX auth_tokens_user ON auth_tokens(user_id);

CREATE TABLE locations (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES locations(id),
  name TEXT NOT NULL,
  code TEXT NOT NULL UNIQUE,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived_at INTEGER
) STRICT;

CREATE TABLE categories (
  id TEXT PRIMARY KEY,
  parent_id TEXT REFERENCES categories(id),
  name TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
) STRICT;

CREATE TABLE statuses (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  color TEXT NOT NULL,
  email_alert INTEGER NOT NULL DEFAULT 0,
  is_default INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  archived_at INTEGER
) STRICT;

CREATE TABLE tools (
  id TEXT PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  photo TEXT,
  thumb TEXT,
  status_id TEXT NOT NULL REFERENCES statuses(id),
  status_since INTEGER NOT NULL,
  location_id TEXT NOT NULL REFERENCES locations(id),
  location_since INTEGER NOT NULL,
  holder_id TEXT REFERENCES users(id),
  holder_since INTEGER NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  archived_at INTEGER
) STRICT;
CREATE INDEX tools_location ON tools(location_id);
CREATE INDEX tools_holder ON tools(holder_id);

CREATE TABLE tool_categories (
  tool_id TEXT NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  category_id TEXT NOT NULL REFERENCES categories(id) ON DELETE CASCADE,
  PRIMARY KEY (tool_id, category_id)
) STRICT, WITHOUT ROWID;

-- Journal unique : prises, rangements, dépôts, statuts, transferts, commentaires.
CREATE TABLE tool_events (
  id TEXT PRIMARY KEY,
  tool_id TEXT NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  type TEXT NOT NULL,
  actor_id TEXT REFERENCES users(id),
  occurred_at INTEGER NOT NULL,
  recorded_at INTEGER NOT NULL,
  payload TEXT NOT NULL DEFAULT '{}'
) STRICT;
CREATE INDEX tool_events_tool ON tool_events(tool_id, occurred_at);

CREATE TABLE transfers (
  id TEXT PRIMARY KEY,
  tool_id TEXT NOT NULL REFERENCES tools(id) ON DELETE CASCADE,
  requested_by TEXT NOT NULL REFERENCES users(id),
  from_location_id TEXT NOT NULL REFERENCES locations(id),
  to_location_id TEXT NOT NULL REFERENCES locations(id),
  planned_date TEXT NOT NULL,
  remark TEXT NOT NULL DEFAULT '',
  state TEXT NOT NULL CHECK (state IN ('requested', 'approved', 'in_transit', 'done', 'cancelled')),
  handled_by TEXT REFERENCES users(id),
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
) STRICT;
CREATE INDEX transfers_date ON transfers(planned_date);
-- Au plus un transfert en cours par outil.
CREATE UNIQUE INDEX transfers_one_active ON transfers(tool_id)
  WHERE state IN ('requested', 'approved', 'in_transit');

CREATE TABLE alert_recipients (
  id TEXT PRIMARY KEY,
  alert_type TEXT NOT NULL CHECK (alert_type IN ('transfer_requested', 'status_changed', 'location_changed')),
  site_id TEXT REFERENCES locations(id) ON DELETE CASCADE,
  email TEXT NOT NULL
) STRICT;

-- File d'envoi des mails : écrite dans la même transaction que l'événement qui la déclenche.
CREATE TABLE emails (
  id TEXT PRIMARY KEY,
  recipient TEXT NOT NULL,
  subject TEXT NOT NULL,
  body TEXT NOT NULL,
  kind TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  sent_at INTEGER,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
) STRICT;
CREATE INDEX emails_pending ON emails(sent_at, next_attempt_at);

-- Résultat de chaque action déjà traitée : un renvoi après coupure réseau ne la rejoue pas.
CREATE TABLE processed_actions (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  result TEXT NOT NULL,
  created_at INTEGER NOT NULL
) STRICT;

CREATE TABLE meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
) STRICT;
INSERT INTO meta (key, value) VALUES ('rev', '1');
`,
  },
];
