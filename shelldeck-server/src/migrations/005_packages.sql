-- 工具包 (2026-12-02, design/v40-pkgs.html): software and offline packages that ShellDeck clients
-- download from this server instead of the internet. Only admins (or a token with pkg:publish)
-- upload; any signed-in user downloads what's visible to them.
--
-- A package is a named thing (Wireshark, AISS 安装包); it has versions. The newest non-withdrawn
-- version is what clients see. A package is either a file (stored in Storage like release files)
-- or an external link (opened in the browser, nothing stored).

CREATE TABLE packages (
  id           uuid PRIMARY KEY,
  name         text NOT NULL,
  -- 'pc' = 电脑上用, 'server' = 服务器上用, 'link' = 外部链接
  category     text NOT NULL CHECK (category IN ('pc', 'server', 'link')),
  description  text NOT NULL DEFAULT '',
  -- Which systems it's for: subset of win, x86_64, aarch64 (empty for links).
  archs        text[] NOT NULL DEFAULT '{}',
  url          text,                       -- external link (category = link)
  -- Suggested command after 传到服务器; shown to the user, never run without them ticking it.
  post_cmd     text,
  -- NULL = every signed-in user; otherwise only members of these teams (system admins see all).
  team_ids     uuid[],
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  -- 下架: hidden from clients, kept for the admin (can be put back).
  withdrawn    boolean NOT NULL DEFAULT false
);
CREATE UNIQUE INDEX packages_name ON packages(lower(name));

CREATE TABLE package_versions (
  id           uuid PRIMARY KEY,
  package_id   uuid NOT NULL REFERENCES packages(id) ON DELETE CASCADE,
  version      text NOT NULL,
  file_name    text,
  storage_key  text,
  size         bigint,
  sha256       text,                       -- hex; clients verify it after download
  -- Chunked upload in progress: bytes received so far (file complete when = size and sha256 set).
  received     bigint NOT NULL DEFAULT 0,
  status       text NOT NULL DEFAULT 'uploading' CHECK (status IN ('uploading', 'ready', 'withdrawn')),
  created_by   uuid REFERENCES users(id) ON DELETE SET NULL,
  created_at   timestamptz NOT NULL DEFAULT now(),
  UNIQUE (package_id, version)
);

CREATE TABLE package_downloads (
  version_id   uuid NOT NULL REFERENCES package_versions(id) ON DELETE CASCADE,
  user_id      uuid REFERENCES users(id) ON DELETE SET NULL,
  device_id    text,
  at           timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX package_downloads_at ON package_downloads(at);
