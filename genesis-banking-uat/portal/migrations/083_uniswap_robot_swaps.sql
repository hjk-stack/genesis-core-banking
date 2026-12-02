-- Step 4b (the bank owner: "go for 4b"): a Uniswap robot swaps from its institution's bank-held Ethereum wallet. Its own addresses
-- besides that wallet (e.g. the institution's MetaMask) are never traded against, a v4 pool keeps the block it began (its
-- positions are read from there on), and every transaction the robot sends is kept with its holds until its receipt is booked.
ALTER TABLE avis_core_v2.trading_robots
 ADD COLUMN own_addresses text[] NOT NULL DEFAULT '{}'
  CONSTRAINT trading_robots_own_addresses CHECK (cardinality(own_addresses)<=20
   AND array_to_string(own_addresses,',') ~ '^(0x[0-9a-f]{40}(,0x[0-9a-f]{40})*)?$'),
 ADD COLUMN pool_block bigint CONSTRAINT trading_robots_pool_block CHECK (pool_block>0);
CREATE TABLE avis_core_v2.trading_robot_chain_txs (
 tx_hash varchar(66) PRIMARY KEY CHECK (tx_hash ~ '^0x[0-9a-f]{64}$'),
 robot_id uuid NOT NULL REFERENCES avis_core_v2.trading_robots,
 order_id uuid UNIQUE REFERENCES avis_core_v2.trading_robot_orders,
 address_id bigint NOT NULL REFERENCES avis_core_v2.user_deposit_addresses,
 kind varchar(8) NOT NULL CHECK (kind IN ('APPROVE','SWAP')),
 nonce bigint NOT NULL CHECK (nonce>=0),
 signed_transaction text NOT NULL,
 locks jsonb NOT NULL DEFAULT '[]',
 status varchar(10) NOT NULL DEFAULT 'SIGNED' CHECK (status IN ('SIGNED','SUBMITTED','CONFIRMED','FAILED')),
 receipt jsonb,
 journal_id uuid REFERENCES avis_core_v2.ledger_journals,
 created_at timestamptz NOT NULL DEFAULT now(),
 updated_at timestamptz NOT NULL DEFAULT now(),
 CHECK ((kind='SWAP')=(order_id IS NOT NULL))
);
-- One open transaction per nonce of a wallet (a failed one gives its nonce back).
CREATE UNIQUE INDEX trading_robot_chain_txs_open ON avis_core_v2.trading_robot_chain_txs(address_id,nonce) WHERE status IN ('SIGNED','SUBMITTED');
