-- The bank owner: "You will now start automatically reporting each movement internally end externally where is AG involved to our
-- node inclusive the 35mln purchase of last week". One report for each booking of the ledger with AG in it (src/node-reports.mjs):
-- a booking inside the bank is written on Ethereum through the bank's own node as a transaction of the register's own address,
-- carrying the report's number and the booking's fingerprint; a movement on the chain is its own transaction. The node's block
-- that holds it is kept here. No AG moves by a report.
-- The register's own address: its key is kept as the wallets' keys are, and it pays the chain's fee of each report from its own Ether.
CREATE TABLE avis_core_v2.node_report_signer (
 one boolean PRIMARY KEY DEFAULT true CHECK (one),
 public_address varchar(42) NOT NULL,
 encrypted_key jsonb NOT NULL,
 created_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE avis_core_v2.node_reports (
 report_no bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 journal_id uuid NOT NULL REFERENCES avis_core_v2.ledger_journals(journal_id),
 currency_code varchar(25) NOT NULL,
 kind varchar(8) NOT NULL CHECK (kind IN ('INTERNAL','EXTERNAL')),
 event_type varchar(50) NOT NULL,
 amount numeric(36,18) NOT NULL CHECK (amount>0),
 booked_at timestamptz NOT NULL,
 fingerprint char(64) NOT NULL,
 status varchar(10) NOT NULL DEFAULT 'WAITING' CHECK (status IN ('WAITING','SENT','REGISTERED')),
 nonce bigint,
 signed_transaction text,
 tx_hash varchar(66),
 block_number bigint,
 block_at timestamptz,
 sent_at timestamptz,
 checked_at timestamptz,
 created_at timestamptz NOT NULL DEFAULT now(),
 UNIQUE (journal_id,currency_code)
);
CREATE INDEX node_reports_open ON avis_core_v2.node_reports(report_no) WHERE status<>'REGISTERED';
