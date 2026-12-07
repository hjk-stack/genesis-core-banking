-- The Treasury-linked GENESIS card (0 USD) is a leftover; keep only the real 5 bn position.
UPDATE avis_core_v2.portfolio_positions SET register_removed = true
 WHERE NOT register_removed AND position_id IN (
  SELECT p.position_id FROM avis_core_v2.portfolio_positions p
  JOIN avis_core_v2.treasury_opening_positions t ON t.booking_id = p.treasury_booking_id
  WHERE t.asset_name LIKE '%GENESIS%');
