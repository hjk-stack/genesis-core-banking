-- The bank owner: "NO block on same security is autorized as long there is from same security still amounts available" and
-- "Let's make 50 sub 003a …b serials each 100mln": a holding is issued sub-series by sub-series, each a token of its own with
-- its own mint. The booked ones stay, in the order they were signed; one issuance of a holding at a time is on its way to
-- Solana, as the next sub-series is named after the ones before it.
ALTER TABLE avis_core_v2.solana_rolling_issuances
 DROP CONSTRAINT solana_rolling_issuances_position_id_key,
 ADD COLUMN created_at timestamptz NOT NULL DEFAULT now();
CREATE UNIQUE INDEX solana_rolling_issuances_open ON avis_core_v2.solana_rolling_issuances(position_id) WHERE status IN ('SETUP','SIGNED');
CREATE INDEX solana_rolling_issuances_position ON avis_core_v2.solana_rolling_issuances(position_id,created_at);
