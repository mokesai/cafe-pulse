-- MOK-255: link inventory rows to Square with two explicit ids.
--
-- inventory_items.square_item_id holds a mix of Square item ids, Square
-- variation ids and 'manual-<uuid>' placeholders. It stays as it is for the
-- code that still reads it. Two new columns say exactly what they hold:
--
--   square_catalog_item_id  the parent Square ITEM id
--   square_variation_id     the Square ITEM_VARIATION id. Square keeps stock
--                           counts per variation, so inventory-count sync and
--                           Push to Square match on this column.
--
-- Pack rows and their single row share both ids (pack-pair invariant), so
-- neither column is unique. Both are filled by the app's Square link step
-- (src/lib/square/inventory-links.ts), which looks the ids up in Square.

ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS square_catalog_item_id text,
  ADD COLUMN IF NOT EXISTS square_variation_id text;

COMMENT ON COLUMN public.inventory_items.square_catalog_item_id IS
  'Square ITEM id this inventory row belongs to (MOK-255). Shared by pack and single rows.';
COMMENT ON COLUMN public.inventory_items.square_variation_id IS
  'Square ITEM_VARIATION id whose stock this row tracks (MOK-255). Shared by pack and single rows.';

CREATE INDEX IF NOT EXISTS idx_inventory_items_tenant_square_variation
  ON public.inventory_items (tenant_id, square_variation_id)
  WHERE square_variation_id IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_inventory_items_tenant_square_catalog_item
  ON public.inventory_items (tenant_id, square_catalog_item_id)
  WHERE square_catalog_item_id IS NOT NULL;
