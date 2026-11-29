ALTER TABLE avis_core_v2.crypto_basket_sessions
 ADD COLUMN destination_account uuid REFERENCES avis_core_v2.ledger_accounts(account_id);
