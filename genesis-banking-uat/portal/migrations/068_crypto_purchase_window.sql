-- The bank's own Purchase window (public/crypto-workspace.mjs): a card payment opened from it returns to the bank page it was
-- opened on, not to the AVIS.Land checkout page. The bank owner: "This is showing up the checkout in a full web page that is a
-- totally bug". Sessions opened for the AVIS.Land checkout keep no origin and return there as before.
ALTER TABLE avis_core_v2.crypto_basket_sessions ADD COLUMN return_origin text
 CHECK (return_origin IS NULL OR return_origin ~ '^https://[a-z0-9.-]+(:[0-9]{1,5})?$');
