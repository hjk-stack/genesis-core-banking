-- The bank owner: "This is not needed as a BIC as it is a domestic server": DOMESTIC written in a peer server's BIC field names a
-- domestic server, which has no BIC.
UPDATE avis_core_v2.bank_connector_profiles SET peer_bic=NULL WHERE peer_bic='DOMESTIC';
