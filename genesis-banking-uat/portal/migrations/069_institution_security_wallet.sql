CREATE TABLE avis_core_v2.institution_security_wallets (
 user_id bigint PRIMARY KEY REFERENCES avis_core_v2.sovereign_users,
 address_id bigint NOT NULL UNIQUE REFERENCES avis_core_v2.crypto_wallet_keys(address_id),
 network text NOT NULL DEFAULT 'SOLANA' CHECK(network='SOLANA'),
 FOREIGN KEY(address_id,user_id,network) REFERENCES avis_core_v2.user_deposit_addresses(address_id,user_id,network)
);
