-- Revert 094: register_removed hides the bond from Portfolio Management too.
-- The wallet-scroller filter is now in the client (securityCards skips positions with no token presence).
UPDATE avis_core_v2.portfolio_positions SET register_removed = false
 WHERE register_removed AND security_id IN (
  SELECT security_id FROM avis_core_v2.portfolio_securities
  WHERE name ILIKE '%GENESIS%');
