-- The bank owner: "Booking into a MetaMask wallet". The converter books the institution's Solana tokens into its own
-- MetaMask wallet: only that wallet's public address is kept here, never a key. The bank's own institutional wallet stays the
-- signer (mint and freeze authority, network fee and rent).
CREATE TABLE avis_core_v2.institution_receiving_wallets (
 user_id bigint NOT NULL REFERENCES avis_core_v2.sovereign_users,
 network varchar(16) NOT NULL CHECK (network='SOLANA'),
 public_address varchar(44) NOT NULL CHECK (public_address ~ '^[1-9A-HJ-NP-Za-km-z]{32,44}$'),
 wallet_kind varchar(16) NOT NULL DEFAULT 'METAMASK' CHECK (wallet_kind='METAMASK'),
 registered_by text NOT NULL,
 registered_at timestamptz NOT NULL DEFAULT now(),
 PRIMARY KEY (user_id,network)
);
