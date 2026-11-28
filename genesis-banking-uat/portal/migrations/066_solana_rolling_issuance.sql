CREATE TABLE avis_core_v2.solana_rolling_issuances (
 record_id varchar(25) PRIMARY KEY,
 token_name text NOT NULL,
 position_id uuid UNIQUE NOT NULL REFERENCES avis_core_v2.portfolio_positions,
 source_quantity numeric(36,18) NOT NULL CHECK (source_quantity > 0),
 address_id bigint NOT NULL REFERENCES avis_core_v2.user_deposit_addresses,
 wallet_address text NOT NULL,
 mint text UNIQUE NOT NULL,
 token_account text NOT NULL,
 signature text UNIQUE NOT NULL,
 transaction_base64 text NOT NULL,
 last_valid_height bigint NOT NULL,
 status text NOT NULL CHECK (status IN ('SIGNED','BOOKED','FAILED')),
 next_check_at timestamptz NOT NULL DEFAULT now(),
 published_at timestamptz,
 journal_id uuid REFERENCES avis_core_v2.ledger_journals,
 CHECK ((status = 'BOOKED') = (journal_id IS NOT NULL))
);
