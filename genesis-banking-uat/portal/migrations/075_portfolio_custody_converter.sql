-- The bank owner: "In account selector must be 'Portfolio Account' as the account number is wrong (Yellow marked is the security
-- account)". A holding names the Correspondent Bank Register account that keeps it in custody.
-- And: "should be called dedicated converter amount and in the treasury should be going to register the dedicated amount (there
-- is a blocking register section)", "Calls 'reserved units'". The dedicated amount is held inside the reserved units until the
-- converter takes it; the registered units stay as they are.
ALTER TABLE avis_core_v2.portfolio_positions
 ADD COLUMN custody_cash_account_id uuid REFERENCES avis_core_v2.external_cash_accounts(cash_account_id),
 ADD COLUMN converter_quantity numeric(36,18) NOT NULL DEFAULT 0
  CONSTRAINT portfolio_positions_converter_quantity CHECK(converter_quantity>=0 AND converter_quantity<=reserved_quantity);
