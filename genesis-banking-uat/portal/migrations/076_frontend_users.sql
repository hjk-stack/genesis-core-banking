-- The bank owner: "The Bank.avispay.online melts into the old system for replacement. this means the existing registration in the
-- old banking user data must be taking over and then replacing the old system. But not now that movement will happen but must be
-- already mapped (data collected)". The bank's mapped copy of every user registered in the old Quantum Banking at avis.land, read
-- from avis.land's read-only link (src/frontend-users.mjs); nothing moves yet, and the old system does not change.
CREATE TABLE avis_core_v2.frontend_users (
 user_key varchar(300) PRIMARY KEY CHECK (user_key ~ '^[pe]:.+$'),
 full_name varchar(140) NOT NULL,
 email varchar(254),
 status varchar(12) CHECK (status IN ('PRIVATE','BUSINESS','VIP','GOLD','INSTITUTE')),
 registered_at timestamptz,
 -- Its registration, Contact incubator, Bio verification, accounts and balances, cards and shops, as avis.land handed them over.
 record jsonb NOT NULL CHECK (jsonb_typeof(record)='object'),
 search text NOT NULL,
 refreshed_at timestamptz NOT NULL DEFAULT now(),
 -- No longer in the old bank's list: the copy stays.
 removed_at timestamptz
);
CREATE INDEX frontend_users_by_name ON avis_core_v2.frontend_users (lower(full_name),user_key);

-- The ID documents and proofs of address of the Bio verification, kept in the bank's own protected storage for bank administrators.
CREATE TABLE avis_core_v2.frontend_user_documents (
 user_key varchar(300) NOT NULL REFERENCES avis_core_v2.frontend_users(user_key),
 kind varchar(10) NOT NULL CHECK (kind IN ('id','address')),
 position smallint NOT NULL CHECK (position BETWEEN 0 AND 20),
 version varchar(32) NOT NULL CHECK (version ~ '^[0-9a-f]{32}$'),
 file_name varchar(200) NOT NULL,
 content_type varchar(100) NOT NULL,
 content bytea NOT NULL CHECK (octet_length(content) BETWEEN 1 AND 10485760),
 sha256 char(64) NOT NULL,
 copied_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_key,kind,position)
);

-- Each refresh from avis.land: who started it, when it ended and how many users and documents it read, or why it stopped.
CREATE TABLE avis_core_v2.frontend_user_refreshes (
 refresh_id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
 started_by varchar(180) NOT NULL,
 started_at timestamptz NOT NULL DEFAULT now(),
 finished_at timestamptz,
 users integer,
 documents integer,
 error varchar(60)
);

-- The approved checklist: "A restriction button for each user with four settings: Open · Review · Blocked for money in and out ·
-- Fully blocked. There is also a separate "Accepted without documents" setting", and the tools for unbanked users: "maximum
-- balance, maximum per transfer and maximum per month. Each limit starts at 2.000 €, or the countervalue at the bank's published
-- rate." The bank's own settings for a user: a refresh from avis.land never changes them; a user without a row has the defaults.
CREATE TABLE avis_core_v2.frontend_user_controls (
 user_key varchar(300) PRIMARY KEY REFERENCES avis_core_v2.frontend_users(user_key),
 restriction varchar(16) NOT NULL DEFAULT 'OPEN' CHECK (restriction IN ('OPEN','REVIEW','BLOCKED_MONEY','BLOCKED_FULL')),
 accepted_without_documents boolean NOT NULL DEFAULT false,
 limit_currency varchar(3) NOT NULL DEFAULT 'EUR' CHECK (limit_currency ~ '^[A-Z]{3}$'),
 max_balance numeric(36,18) NOT NULL DEFAULT 2000 CHECK (max_balance>=0),
 max_transfer numeric(36,18) NOT NULL DEFAULT 2000 CHECK (max_transfer>=0),
 max_month numeric(36,18) NOT NULL DEFAULT 2000 CHECK (max_month>=0),
 updated_by varchar(180) NOT NULL,
 updated_at timestamptz NOT NULL DEFAULT now()
);
