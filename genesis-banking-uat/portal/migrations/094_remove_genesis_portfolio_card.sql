-- The GENESIS bond's portfolio position card in the wallet scroller is a leftover from early development.
-- Remove it from the scroller (portfoliosecuritywallets filters WHERE NOT p.register_removed).
-- The 5 billion USD Treasury opening position is unaffected (treasury_opening_positions is a separate table).
UPDATE avis_core_v2.portfolio_positions SET register_removed = true
 WHERE NOT register_removed AND security_id IN (
  SELECT security_id FROM avis_core_v2.portfolio_securities
  WHERE name ILIKE '%GENESIS%');
