-- The bank owner, on the live wallet (3-4 Dec 2026): Receive ETH still showed a different address
-- (0x3b75...) than AG and AGi (0x5e30...), where the coins sit and where the ETH for their network fee was
-- delivered. "ETH should not have a other address than AG and AGi." Two earlier tries could not fix the
-- institution's own wallet: 089 only re-pointed ETH where AG/AGi carry an explicit ETHEREUM route, but here
-- AG and AGi receive through their primary deposit address with no route; 090 pointed at a hardcoded coin
-- address that did not match the address stored in the live wallet, so it matched nothing.
-- Fix it with no hardcoded address: point ETH's route at the exact address AG resolves to for each holder,
-- computed the same way the wallet screen resolves a receiving address (assetReceivingWallet / cryptoWalletRows):
-- AG's own route address, or its primary deposit address when AG has no route. Only the route moves; the
-- foreign key keeps ETH on an address the holder already owns, and no deposit address, signing key, provenance
-- or balance is created or changed. ETH there is what pays the AG/AGi network fee, so it must sit where they do.
INSERT INTO avis_core_v2.crypto_asset_wallet_routes(user_id,asset_id,network,address_id)
SELECT ag.user_id,'ethereum','ETHEREUM',ag.address_id FROM (
  SELECT l.user_id,min(d.address_id) AS address_id
   FROM avis_core_v2.ledger_accounts l
   JOIN avis_core_v2.crypto_assets a ON a.currency_code=l.currency_code
   LEFT JOIN avis_core_v2.crypto_asset_wallet_routes r
     ON r.user_id=l.user_id AND r.asset_id=a.asset_id AND r.network=l.network
   JOIN avis_core_v2.user_deposit_addresses d
     ON d.user_id=l.user_id AND d.network=l.network
      AND (d.address_id=r.address_id OR (r.address_id IS NULL AND d.is_primary))
   WHERE a.currency_code='AG' AND l.network='ETHEREUM'
     AND l.owner_type='USER' AND l.account_category='LIABILITY'
   GROUP BY l.user_id
) ag
WHERE EXISTS (SELECT 1 FROM avis_core_v2.crypto_asset_networks n WHERE n.asset_id='ethereum' AND n.network='ETHEREUM')
ON CONFLICT (user_id,asset_id,network) DO UPDATE SET address_id=EXCLUDED.address_id;
