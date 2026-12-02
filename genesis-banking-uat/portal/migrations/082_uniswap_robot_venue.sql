-- The bank owner: "nautilus must trade our 3 coins". A W-effect robot can watch the Uniswap pool of an AVIS Greens coin on
-- Ethereum: the venue UNISWAP names its pool (a v3 pool address or a v4 pool id) and the pool's fee tier.
DO $$ DECLARE c text; BEGIN
 FOR c IN SELECT conname FROM pg_constraint WHERE conrelid='avis_core_v2.trading_robots'::regclass AND contype='c'
  AND pg_get_constraintdef(oid) LIKE '%venue%' LOOP
  EXECUTE format('ALTER TABLE avis_core_v2.trading_robots DROP CONSTRAINT %I',c);
 END LOOP;
END $$;
ALTER TABLE avis_core_v2.trading_robots
 ADD CONSTRAINT trading_robots_venue_check CHECK (venue IN ('AVIS','BINANCE','UNISWAP')),
 ADD COLUMN pool_version smallint CHECK (pool_version IN (3,4)),
 ADD COLUMN pool_ref varchar(66) CHECK (pool_ref ~ '^0x([0-9a-f]{40}|[0-9a-f]{64})$'),
 ADD COLUMN pool_fee integer CHECK (pool_fee IN (100,500,3000,10000)),
 ADD CONSTRAINT trading_robots_uniswap_pool CHECK ((venue='UNISWAP')=(pool_version IS NOT NULL AND pool_ref IS NOT NULL AND pool_fee IS NOT NULL));
