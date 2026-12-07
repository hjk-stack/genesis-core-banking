-- The GENESIS bond's portfolio position card in the wallet scroller is a leftover from early development.
-- Remove it from the scroller (portfoliosecuritywallets filters WHERE NOT p.register_removed).
-- The 5 billion USD Treasury opening position is unaffected (treasury_opening_positions is a separate table).
UPDATE avis_core_v2.portfolio_positions SET register_removed = true
 WHERE NOT register_removed AND position_id IN (
  SELECT p.position_id FROM avis_core_v2.portfolio_positions p
  JOIN avis_core_v2.treasury_opening_positions t ON t.booking_id = p.treasury_booking_id
  WHERE t.asset_name LIKE '%GENESIS%');
