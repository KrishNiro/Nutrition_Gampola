CREATE TABLE schools (
  id serial PRIMARY KEY,
  census text NOT NULL UNIQUE,
  name text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id serial PRIMARY KEY,
  username text NOT NULL UNIQUE,
  display_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'officer', 'teacher', 'nutrition', 'finance')),
  school_id integer REFERENCES schools(id) ON DELETE RESTRICT,
  password_hash text NOT NULL,
  active boolean NOT NULL DEFAULT true,
  must_change_password boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  CONSTRAINT users_teacher_school_check CHECK (role <> 'teacher' OR school_id IS NOT NULL)
);
CREATE INDEX users_school_idx ON users(school_id);

CREATE TABLE reports (
  id serial PRIMARY KEY,
  kind text NOT NULL CHECK (kind IN ('monitoring', 'students', 'nutrition', 'expenditure')),
  school_id integer NOT NULL REFERENCES schools(id) ON DELETE RESTRICT,
  author_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  period text NOT NULL,
  record_key text NOT NULL UNIQUE,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'submitted', 'edit_requested', 'reopened')),
  version integer NOT NULL DEFAULT 1 CHECK (version > 0),
  data jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(data) = 'object'),
  submitted_data jsonb,
  submitted_at timestamptz,
  edit_reason text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX reports_kind_period_school_idx ON reports(kind, period, school_id);
CREATE INDEX reports_author_idx ON reports(author_id);
CREATE INDEX reports_status_idx ON reports(status);

CREATE TABLE report_revisions (
  id serial PRIMARY KEY,
  report_id integer NOT NULL REFERENCES reports(id) ON DELETE RESTRICT,
  version integer NOT NULL CHECK (version > 0),
  data jsonb NOT NULL,
  status text NOT NULL,
  actor_id integer NOT NULL REFERENCES users(id) ON DELETE RESTRICT,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX report_revisions_report_version_idx ON report_revisions(report_id, version);

CREATE TABLE audit_log (
  id serial PRIMARY KEY,
  actor_id integer REFERENCES users(id) ON DELETE SET NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id integer,
  detail jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX audit_log_entity_idx ON audit_log(entity_type, entity_id);

CREATE TABLE password_resets (
  id serial PRIMARY KEY,
  user_id integer NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX password_resets_user_idx ON password_resets(user_id);

-- connect-pg-simple uses this table for server-side sessions.
CREATE TABLE session (
  sid varchar NOT NULL PRIMARY KEY,
  sess json NOT NULL,
  expire timestamp(6) NOT NULL
);
CREATE INDEX session_expire_idx ON session(expire);
