-- The bank owner, after 084 went live: "ETH has a different address then AGs". 084 left the live ETH wallet on its own
-- address: one of its guards held there (ETH booked on the wallet, or an ETH route of its own). The ETH wallet's own address
-- never held any ETH (on chain: no balance, no transaction), while the ETH sent for the coins' network fees sits at the AG/AGi
-- address. So ETH is routed to the address of the holder's AG and AGi, replacing an ETH route of its own; only a holder with an
-- ETH deposit recorded at another address keeps it. No signing key is created or moved.
INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id)
SELECT r.user_id,'ethereum','ETHEREUM',min(r.address_id)
 FROM avis_core_v2.crypto_asset_provenance p
 JOIN avis_core_v2.crypto_asset_wallet_routes r USING(user_id,asset_id,network)
 WHERE p.network='ETHEREUM'
 GROUP BY r.user_id HAVING count(DISTINCT r.address_id)=1
  AND NOT EXISTS (SELECT 1 FROM avis_core_v2.crypto_wallet_deposits w WHERE w.user_id=r.user_id AND w.network='ETHEREUM'
   AND w.asset_id='ethereum' AND w.address_id<>min(r.address_id))
ON CONFLICT (user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id;
