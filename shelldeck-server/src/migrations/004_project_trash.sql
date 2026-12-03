-- Deleting a team project moves it to a recycle bin (回收站) instead of dropping the rows, so a
-- mistaken delete can be undone from the admin UI. Purging from the bin removes it for real.
--
-- While deleted_at is set the project behaves like an archived one for members (invisible, no
-- download / sync) but clients are told it was DELETED, not taken down: their local copy is then
-- offered 重新上传到团队 / 转为我的项目 instead of staying locked.
ALTER TABLE team_projects ADD COLUMN deleted_at timestamptz;
ALTER TABLE team_projects ADD COLUMN deleted_by uuid REFERENCES users(id) ON DELETE SET NULL;
CREATE INDEX team_projects_deleted ON team_projects(team_id) WHERE deleted_at IS NOT NULL;

-- The project code stays unique per team among projects that are not in the bin, so a member can
-- re-upload a deleted project under its old code. Restoring checks that the code is free again.
DROP INDEX IF EXISTS team_projects_code;
CREATE UNIQUE INDEX team_projects_code ON team_projects(team_id, upper(code)) WHERE deleted_at IS NULL;
