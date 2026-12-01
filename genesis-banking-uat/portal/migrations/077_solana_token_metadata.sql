-- The bank owner: the converter's final product is "a real token tradable" that must "fit conform regulations", with the
-- register's fields on the chain (Token-2022 metadata). Its fields do not fit one Solana transaction: the setup writes the
-- mint and its metadata, the issue its supply. A setup awaiting finalization has no issue transaction yet.
ALTER TABLE avis_core_v2.solana_rolling_issuances
 ADD COLUMN token_program text NOT NULL DEFAULT 'spl-token' CHECK (token_program IN ('spl-token','token-2022')),
 ADD COLUMN token_terms jsonb,
 ADD COLUMN setup_signature text UNIQUE,
 ADD COLUMN setup_transaction_base64 text,
 ADD COLUMN setup_last_valid_height bigint,
 ALTER COLUMN signature DROP NOT NULL,
 ALTER COLUMN transaction_base64 DROP NOT NULL,
 ALTER COLUMN last_valid_height DROP NOT NULL,
 DROP CONSTRAINT solana_rolling_issuances_status_check,
 ADD CONSTRAINT solana_rolling_issuances_status_check CHECK (status IN ('SETUP','SIGNED','BOOKED','FAILED')),
 ADD CONSTRAINT solana_rolling_issuances_issue_signed CHECK (status NOT IN ('SIGNED','BOOKED')
  OR (signature IS NOT NULL AND transaction_base64 IS NOT NULL AND last_valid_height IS NOT NULL)),
 ADD CONSTRAINT solana_rolling_issuances_setup CHECK ((token_program='token-2022')=(setup_signature IS NOT NULL)
  AND (setup_signature IS NULL)=(setup_transaction_base64 IS NULL) AND (setup_signature IS NULL)=(setup_last_valid_height IS NULL)
  AND (token_program='token-2022')=(token_terms IS NOT NULL));
