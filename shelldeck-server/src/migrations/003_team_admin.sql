-- Teams, reworked (design/v28-team3.html).
--
-- Two changes from 002:
--
-- 1. Management moves to the admin web UI. Teams are created there, members are added from existing
--    accounts, and permissions are set per member. Invite codes are gone.
--
-- 2. Secrets are encrypted by the server, not the client. The master key lives in the server's
--    environment (SECRET_KEY), never in this database; see src/secretbox.ts. A member who is allowed
--    to read a project gets plaintext over TLS and stores it in their own local vault. This replaces
--    the team password, so teams.key_salt / wrapped_key / key_check are no longer used.
--
-- Roles: viewer = download only; editor = may sync changes back; admin = may also manage this team's
-- members. `can_upload` (share a new project) and `can_export` (export an offline pack) are separate
-- per-member flags, because they let data leave the server.

DROP TABLE IF EXISTS team_invites;

-- Old role names (owner/maintainer/member/viewer) collapse to three.
ALTER TABLE team_members DROP CONSTRAINT IF EXISTS team_members_role_check;
UPDATE team_members SET role = CASE role WHEN 'owner' THEN 'admin' WHEN 'maintainer' THEN 'editor' WHEN 'member' THEN 'editor' ELSE 'viewer' END;
ALTER TABLE team_members ADD CONSTRAINT team_members_role_check CHECK (role IN ('admin', 'editor', 'viewer'));
ALTER TABLE team_members ADD COLUMN can_upload boolean NOT NULL DEFAULT false;
ALTER TABLE team_members ADD COLUMN can_export boolean NOT NULL DEFAULT false;
-- Team admins always have both; make that true for existing rows.
UPDATE team_members SET can_upload = true, can_export = true WHERE role = 'admin';
ALTER TABLE team_members ADD COLUMN added_by uuid REFERENCES users(id) ON DELETE SET NULL;
-- Last successful sync, shown in the admin member list.
ALTER TABLE team_members ADD COLUMN last_sync_at timestamptz;

-- The client no longer wraps the team key, so these columns are dead. Keep key_version: it still
-- tags ciphertext so a future master-key rotation can tell old rows from new ones.
ALTER TABLE teams DROP COLUMN IF EXISTS key_salt;
ALTER TABLE teams DROP COLUMN IF EXISTS wrapped_key;
ALTER TABLE teams DROP COLUMN IF EXISTS key_check;
ALTER TABLE team_members DROP COLUMN IF EXISTS wrapped_key;
DROP TABLE IF EXISTS user_keys;

-- Who may see a team in the admin UI is decided by the account role, so teams need no owner column;
-- created_by stays for the log.
ALTER TABLE teams ADD COLUMN archived boolean NOT NULL DEFAULT false;

-- Secrets are now server-encrypted. Existing rows (if any) were encrypted with a team password the
-- server never had, so they cannot be re-encrypted here: drop them and let members re-upload.
-- Safe in practice because no team has been used in production yet.
DELETE FROM team_secrets;

-- Every read of a secret is recorded: this is the trail for "who took which passwords".
CREATE TABLE secret_access (
  id          bigserial PRIMARY KEY,
  at          timestamptz NOT NULL DEFAULT now(),
  team_id     uuid REFERENCES teams(id) ON DELETE CASCADE,
  project_id  uuid REFERENCES team_projects(id) ON DELETE SET NULL,
  user_id     uuid REFERENCES users(id) ON DELETE SET NULL,
  user_name   text NOT NULL DEFAULT '',
  -- 'download' (first full copy), 'sync' (pull during a sync), 'export' (offline pack)
  action      text NOT NULL,
  secrets     integer NOT NULL DEFAULT 0,
  ip          text NOT NULL DEFAULT ''
);
CREATE INDEX secret_access_team_at ON secret_access(team_id, id DESC);
CREATE INDEX secret_access_user_at ON secret_access(user_id, id DESC);
