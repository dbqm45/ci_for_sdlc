-- Undoes migration 2 (organizations, docs/plan-wielodostepnosc.md, step 3), to go back to a server from before it.
-- Stop the server first. Run as the role that owns the tables (the one in CI_DATABASE_URL):
--   psql "$CI_DATABASE_URL" -v ON_ERROR_STOP=1 -f packages/server/sql/rollback-organizations.sql
-- No row is deleted: the older server finds a workspace's rows by its id, which is unique in the installation.
-- A later update runs the migration again, and the server gives the rows back to their organizations.
begin;
drop policy ci_documents_scope on ci_documents;
drop policy ci_log_entries_scope on ci_log_entries;
alter table ci_documents drop column organization;
alter table ci_log_entries drop column organization;
create policy ci_documents_workspace on ci_documents
  using (workspace = current_setting('ci.workspace', true))
  with check (workspace = current_setting('ci.workspace', true));
create policy ci_log_entries_workspace on ci_log_entries
  using (workspace = current_setting('ci.workspace', true))
  with check (workspace = current_setting('ci.workspace', true));
delete from ci_schema_migrations where version = 2;
commit;
