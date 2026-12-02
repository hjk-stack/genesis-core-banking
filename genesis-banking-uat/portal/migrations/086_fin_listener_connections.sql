-- The bank owner, after a peer bank whose address is whitelisted was closed on port 8443 with no trace ("Go", 2 December): each
-- connection the listening port sees - when, the address the bank saw, and whether it was let in, refused, or broke off in TLS.
CREATE TABLE avis_core_v2.fin_terminal_listener_connections (
 connection_id bigserial PRIMARY KEY,
 seen_at timestamptz NOT NULL DEFAULT now(),
 address varchar(64) NOT NULL,
 outcome varchar(16) NOT NULL CHECK (outcome IN ('ACCEPTED','REFUSED','TLS_FAILED')),
 detail varchar(80)
);
