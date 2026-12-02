-- A peer server registered in the FinTerminal without a BIC - the bank owner: "not all the banks having BIC, remove that check. Must be
-- optional" - is known by its IP address. A BIC given is still checked as one (the column's own check).
ALTER TABLE avis_core_v2.bank_connector_profiles ALTER COLUMN peer_bic DROP NOT NULL;
