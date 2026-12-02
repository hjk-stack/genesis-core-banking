-- The bank owner: "ETH should not have a others address then AG and AGi". A holder's AG and AGi sit at their historical
-- wallet (026); ETH, which pays those coins' network fee, is routed to that same address, so ETH sent there is booked on the
-- holder's ETH wallet. Only the route is added: no signing key is created or moved, and a holder whose ETH already has a
-- route of its own, or ETH booked on another address, keeps it.
INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id)
SELECT r.user_id,'ethereum','ETHEREUM',min(r.address_id)
 FROM avis_core_v2.crypto_asset_provenance p
 JOIN avis_core_v2.crypto_asset_wallet_routes r USING(user_id,asset_id,network)
 WHERE p.network='ETHEREUM'
  AND NOT EXISTS (SELECT 1 FROM avis_core_v2.ledger_accounts l WHERE l.owner_type='USER' AND l.user_id=r.user_id
   AND l.currency_code='ETH' AND l.network='ETHEREUM' AND l.wallet_scope IN ('FUNDING','CUSTODY')
   AND (l.available_balance<>0 OR l.locked_balance<>0))
 GROUP BY r.user_id HAVING count(DISTINCT r.address_id)=1
ON CONFLICT (user_id,asset_id,network) DO NOTHING;
