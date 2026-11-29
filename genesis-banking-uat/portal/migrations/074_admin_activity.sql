-- The bank owner: "make a protocol listing into a data collector about the activities each user does. That data collector protocol
-- must be accessible only to my Super-Admin access and mounted into my admin registrar by side of each bank admin as a popup window
-- and pdf printer". Every sign-in and every action a bank administrator sends to the bank - done or refused - with when, who, what
-- and on what (src/admin-activity.mjs); written once, never changed or deleted.
CREATE TABLE avis_core_v2.admin_activity (
 activity_id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 at timestamptz NOT NULL DEFAULT now(),
 principal text CHECK (principal IS NULL OR length(principal) BETWEEN 1 AND 300),
 name text CHECK (name IS NULL OR length(name) BETWEEN 1 AND 80),
 username text CHECK (username IS NULL OR length(username) BETWEEN 1 AND 100),
 actor_id text CHECK (actor_id IS NULL OR length(actor_id) BETWEEN 1 AND 200),
 action text NOT NULL CHECK (length(action) BETWEEN 1 AND 120),
 path text NOT NULL CHECK (length(path) BETWEEN 1 AND 300),
 subject jsonb NOT NULL DEFAULT '{}'::jsonb,
 outcome text NOT NULL CHECK (outcome IN ('DONE','REFUSED')),
 status smallint NOT NULL,
 code text CHECK (code IS NULL OR length(code) BETWEEN 1 AND 80)
);
CREATE INDEX admin_activity_by_principal ON avis_core_v2.admin_activity(principal,at DESC,activity_id DESC);
CREATE TRIGGER immutable_admin_activity BEFORE UPDATE OR DELETE ON avis_core_v2.admin_activity
 FOR EACH ROW EXECUTE FUNCTION avis_core_v2.immutable_record();
