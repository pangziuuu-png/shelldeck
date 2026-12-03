-- Teams, phase 1 (see design/v24-team.html).
--
-- Crypto model: a team has one random 32-byte team key, generated on the client. It is wrapped with a
-- key derived (scrypt) from the team password the user chooses, and only the wrapped form is stored here
-- (teams.wrapped_key + key_salt). Anyone who knows the team password can unwrap it; the server cannot.
-- Secrets (passwords, private keys, certs) are encrypted with the team key on the client; the server
-- only ever sees ciphertext. Losing the team password means the ciphertext stays unreadable - by design.

ALTER TABLE teams ADD COLUMN key_salt text;         -- base64, scrypt salt for the password-derived key
ALTER TABLE teams ADD COLUMN wrapped_key text;      -- team key encrypted under the password-derived key
ALTER TABLE teams ADD COLUMN key_check text;        -- short ciphertext used to verify a typed password
ALTER TABLE teams ADD COLUMN key_version integer NOT NULL DEFAULT 1;  -- bumped when the password is rotated

-- Project identity inside a team is the project code (same code as the client, unique per team).
ALTER TABLE team_projects ADD COLUMN code text;
ALTER TABLE team_projects ADD COLUMN note text NOT NULL DEFAULT '';
ALTER TABLE team_projects ADD COLUMN archived boolean NOT NULL DEFAULT false;
CREATE UNIQUE INDEX team_projects_code ON team_projects(team_id, upper(code));
CREATE INDEX team_projects_team ON team_projects(team_id);

-- One-time invite codes. Only the hash is stored; the code is shown to the inviter once.
CREATE TABLE team_invites (
  id          uuid PRIMARY KEY,
  team_id     uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  code_hash   text NOT NULL UNIQUE,
  role        text NOT NULL CHECK (role IN ('owner', 'maintainer', 'member', 'viewer')),
  created_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at  timestamptz NOT NULL DEFAULT now(),
  expires_at  timestamptz NOT NULL,
  used_at     timestamptz,
  used_by     uuid REFERENCES users(id) ON DELETE SET NULL,
  revoked_at  timestamptz
);
CREATE INDEX team_invites_team ON team_invites(team_id);

-- Who changed what in a team (shown in the client and the admin pages).
CREATE TABLE team_log (
  id          bigserial PRIMARY KEY,
  team_id     uuid NOT NULL REFERENCES teams(id) ON DELETE CASCADE,
  project_id  uuid REFERENCES team_projects(id) ON DELETE SET NULL,
  at          timestamptz NOT NULL DEFAULT now(),
  actor_id    uuid REFERENCES users(id) ON DELETE SET NULL,
  actor_name  text NOT NULL DEFAULT '',
  action      text NOT NULL,
  detail      jsonb NOT NULL DEFAULT '{}',
  ip          text NOT NULL DEFAULT ''
);
CREATE INDEX team_log_team_at ON team_log(team_id, id DESC);

-- Per-item revisions so sync can detect "both sides changed this" without diffing whole projects.
-- kind: 'env' | 'conn' | 'console' | 'cert' | 'meta'; key is the client's stable id for that item.
CREATE TABLE project_items (
  project_id  uuid NOT NULL REFERENCES team_projects(id) ON DELETE CASCADE,
  kind        text NOT NULL,
  key         text NOT NULL,
  data        jsonb NOT NULL,                 -- non-secret fields
  revision    bigint NOT NULL,                -- project revision this item last changed at
  deleted     boolean NOT NULL DEFAULT false,
  updated_by  uuid REFERENCES users(id) ON DELETE SET NULL,
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (project_id, kind, key)
);
CREATE INDEX project_items_rev ON project_items(project_id, revision);

-- Secrets get their own revision too (ciphertext only; see the crypto note above).
ALTER TABLE team_secrets ADD COLUMN deleted boolean NOT NULL DEFAULT false;
ALTER TABLE team_secrets ADD COLUMN key_version integer NOT NULL DEFAULT 1;
