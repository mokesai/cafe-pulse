-- MOK-179: how much one counted unit of an item holds, e.g. a syrup bottle holds 750 ml,
-- an oat-milk carton 32 oz. Lets a recipe that uses "0.75 oz" deplete stock counted in bottles.
-- Both set or both empty.
ALTER TABLE public.inventory_items
  ADD COLUMN IF NOT EXISTS content_qty numeric(12,4),
  ADD COLUMN IF NOT EXISTS content_unit text;

ALTER TABLE public.inventory_items
  DROP CONSTRAINT IF EXISTS inventory_items_content_size_check;

ALTER TABLE public.inventory_items
  ADD CONSTRAINT inventory_items_content_size_check CHECK (
    (content_qty IS NULL AND content_unit IS NULL)
    OR (
      content_qty > 0
      AND content_unit IN ('lb', 'oz', 'gallon', 'liter', 'ml')
    )
  );

COMMENT ON COLUMN public.inventory_items.content_qty IS
  'Amount one stock unit holds, in content_unit (e.g. 750 for a 750 ml bottle). Used to convert recipe amounts into stock units.';
COMMENT ON COLUMN public.inventory_items.content_unit IS
  'Unit of content_qty: lb, oz, gallon, liter or ml.';
