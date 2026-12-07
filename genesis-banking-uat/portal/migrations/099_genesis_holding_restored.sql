-- Reported directly, 7 December 2026: "The quantities must be 5,000,000" and "We have 5.000.000 units of bonds each having
-- 1000 denomination that makes 5.000.000.000 issued bonds". That holding was registered all along: Portfolio Management showed
-- "5.000.000.000,00 USD · 5.000.000,00 units" beside an empty second GENESIS tile ("The second i can delete ?"). Migration 096
-- then hid the holding linked to the Treasury booking - the real one - and left the empty tile, so the editor read
-- "Registered units 0". The real holding returns exactly as it was registered; nothing is entered here.
UPDATE avis_core_v2.portfolio_positions p SET register_removed=false,version=p.version+1,updated_at=now()
 FROM avis_core_v2.treasury_opening_positions t
 WHERE t.booking_id=p.treasury_booking_id AND t.asset_name LIKE '%GENESIS%' AND p.register_removed AND p.quantity>0;
-- The empty tile goes only while the real holding stands, so GENESIS is never left without one.
UPDATE avis_core_v2.portfolio_positions p SET register_removed=true,version=p.version+1,updated_at=now()
 FROM avis_core_v2.portfolio_securities s
 WHERE s.security_id=p.security_id AND s.isin='USU3712QAA05' AND NOT p.register_removed
  AND p.quantity=0 AND p.reserved_quantity=0 AND p.treasury_booking_id IS NULL
  AND EXISTS (SELECT 1 FROM avis_core_v2.portfolio_positions r
   JOIN avis_core_v2.treasury_opening_positions t ON t.booking_id=r.treasury_booking_id
   WHERE t.asset_name LIKE '%GENESIS%' AND r.security_id=p.security_id AND NOT r.register_removed AND r.quantity>0);
