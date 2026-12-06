-- The bank owner: "The incoming assets are in its Standard denominations. But the converting is always 1. That means the
-- registering field needs another field for the 1 denomination register": the token denomination is separated from the bond
-- denomination so the converter register can show both.
ALTER TABLE avis_core_v2.portfolio_securities
 ADD COLUMN token_denomination numeric(36,18) NOT NULL DEFAULT 1
  CHECK(token_denomination>0 AND token_denomination<>'NaN'::numeric);
