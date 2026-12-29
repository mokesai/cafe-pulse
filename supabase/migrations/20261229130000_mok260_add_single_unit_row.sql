-- MOK-260: "Add Single-Unit Row" turns a box-counted inventory row into a pack pair.
--
-- Some supplies are bought by the box but used one piece at a time (paper bags, 2000ct). Stored as
-- one row with pack_size 1, a recipe line of "1 each" takes a whole box per sale. The fix is the
-- pack-pair layout described in CLAUDE.md: the row becomes the pack row (pack_size = pieces per
-- box, stock 0) and a new single row (pack_size 1, same Square ids, cost per piece) holds the stock
-- in pieces.
--
-- This function does all of it in one transaction, so a failure part-way can't leave a pack row
-- with no stock and no single row. It accepts:
--   * a row with pack_size 1 (stock counted in boxes): p_pack_size is required;
--   * a pack row (pack_size > 1) with no single row: p_pack_size may be NULL or must match.
-- It refuses a row that already shares its Square id with another live row (already paired).
--
-- Low-stock levels for the single row are in pieces. The operator sets them in the dialog,
-- which pre-fills them with the row's box levels × pieces per box; when they are NULL the
-- function uses that same scaling.

CREATE OR REPLACE FUNCTION public.add_single_unit_row(
  p_tenant_id uuid,
  p_item_id uuid,
  p_pack_size numeric,
  p_single_name text,
  p_minimum_threshold integer DEFAULT NULL,
  p_reorder_point integer DEFAULT NULL,
  p_actor_id uuid DEFAULT NULL
)
RETURNS jsonb
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  v_row public.inventory_items%ROWTYPE;
  v_size numeric;
  v_box_price numeric;
  v_piece_cost numeric;
  v_pieces numeric;
  v_single_id uuid;
  v_min integer;
  v_reorder integer;
  v_now timestamptz := timezone('utc', now());
BEGIN
  IF p_tenant_id IS NULL THEN
    RAISE EXCEPTION 'add_single_unit_row: tenant id is required';
  END IF;
  IF p_single_name IS NULL OR btrim(p_single_name) = '' THEN
    RAISE EXCEPTION 'add_single_unit_row: a name for the single-unit row is required'
      USING ERRCODE = 'check_violation';
  END IF;

  SELECT * INTO v_row
  FROM public.inventory_items
  WHERE id = p_item_id AND tenant_id = p_tenant_id AND deleted_at IS NULL
  FOR UPDATE;

  IF NOT FOUND THEN
    RAISE EXCEPTION 'add_single_unit_row: item % not found for tenant %', p_item_id, p_tenant_id
      USING ERRCODE = 'no_data_found';
  END IF;

  -- Pieces per box: the row's own pack_size if it is already a pack row, else the caller's.
  IF v_row.pack_size > 1 THEN
    IF p_pack_size IS NOT NULL AND p_pack_size <> v_row.pack_size THEN
      RAISE EXCEPTION 'add_single_unit_row: this row is already a pack of %; pieces per box must match',
        v_row.pack_size USING ERRCODE = 'check_violation';
    END IF;
    v_size := v_row.pack_size;
  ELSE
    IF p_pack_size IS NULL OR p_pack_size <= 1 THEN
      RAISE EXCEPTION 'add_single_unit_row: pieces per box must be more than 1'
        USING ERRCODE = 'check_violation';
    END IF;
    v_size := p_pack_size;
  END IF;

  -- Already paired: another live row shares this row's Square link (the same test recipe
  -- depletion and receiving use: variation id first, then square_item_id).
  IF EXISTS (
    SELECT 1 FROM public.inventory_items s
    WHERE s.tenant_id = p_tenant_id
      AND s.deleted_at IS NULL
      AND s.id <> v_row.id
      AND (
        (v_row.square_variation_id IS NOT NULL AND s.square_variation_id = v_row.square_variation_id)
        OR (v_row.square_variation_id IS NULL AND s.square_item_id = v_row.square_item_id)
      )
  ) THEN
    RAISE EXCEPTION 'add_single_unit_row: this item already has a pack-pair row'
      USING ERRCODE = 'unique_violation';
  END IF;

  -- Box price: the entered package cost when there is one, else derived from unit_cost.
  -- A pack_size 1 row's unit_cost is the price of one box; a pack row's is per piece.
  v_box_price := COALESCE(
    v_row.package_cost,
    CASE WHEN v_row.pack_size > 1 THEN COALESCE(v_row.unit_cost, 0) * v_row.pack_size
         ELSE COALESCE(v_row.unit_cost, 0) END
  );
  v_piece_cost := round(v_box_price / v_size, 4);
  -- Stock on the row is counted in boxes (a pack row with no single row keeps it in packs too).
  v_pieces := COALESCE(v_row.current_stock, 0) * v_size;

  -- Low-stock levels in pieces: the operator's, else the box levels scaled to pieces.
  v_min := COALESCE(p_minimum_threshold, (v_row.minimum_threshold * v_size)::integer);
  v_reorder := COALESCE(p_reorder_point, (v_row.reorder_point * v_size)::integer);
  IF v_min < 0 OR v_reorder < v_min THEN
    RAISE EXCEPTION 'add_single_unit_row: minimum must be 0 or more and reorder point at least the minimum'
      USING ERRCODE = 'check_violation';
  END IF;

  -- The current row becomes the pack row. Its stock always moves to the single row: a pack row
  -- with a single row shows 0 and can't be adjusted in the UI, so anything left here is stranded.
  UPDATE public.inventory_items
  SET pack_size = v_size,
      package_cost = round(v_box_price, 4),
      unit_cost = v_piece_cost,
      current_stock = 0,
      updated_at = v_now
  WHERE id = v_row.id AND tenant_id = p_tenant_id;

  -- The single row: same Square ids, supplier and type; low-stock levels in pieces.
  INSERT INTO public.inventory_items (
    tenant_id, supplier_id, square_item_id, square_catalog_item_id, square_variation_id,
    item_name, pack_size, package_cost, unit_cost, current_stock,
    minimum_threshold, reorder_point, unit_type, item_type, is_ingredient, auto_decrement,
    location, notes, package_label, content_qty, content_unit, last_restocked_at
  ) VALUES (
    p_tenant_id, v_row.supplier_id, v_row.square_item_id, v_row.square_catalog_item_id,
    v_row.square_variation_id,
    btrim(p_single_name), 1, v_piece_cost, v_piece_cost, v_pieces,
    v_min, v_reorder,
    v_row.unit_type, v_row.item_type, v_row.is_ingredient, v_row.auto_decrement,
    v_row.location, v_row.notes, v_row.package_label, v_row.content_qty, v_row.content_unit,
    v_row.last_restocked_at
  )
  RETURNING id INTO v_single_id;

  -- Record the move on both rows so it shows in stock history.
  IF COALESCE(v_row.current_stock, 0) <> 0 THEN
    INSERT INTO public.stock_movements (
      tenant_id, inventory_item_id, movement_type, quantity_change,
      previous_stock, new_stock, unit_cost, reference_id, notes, created_by
    ) VALUES
      (p_tenant_id, v_row.id, 'transfer', -v_row.current_stock,
       v_row.current_stock, 0, round(v_box_price, 4), v_single_id::text,
       'Add single-unit row: moved to single row as pieces', p_actor_id),
      (p_tenant_id, v_single_id, 'transfer', v_pieces,
       0, v_pieces, v_piece_cost, v_row.id::text,
       'Add single-unit row: moved from pack row ('
         || trim_scale(v_row.current_stock) || ' × ' || trim_scale(v_size) || ')',
       p_actor_id);
  END IF;

  RETURN jsonb_build_object(
    'pack_item_id', v_row.id,
    'single_item_id', v_single_id,
    'pack_size', v_size,
    'box_price', round(v_box_price, 4),
    'piece_cost', v_piece_cost,
    'boxes_moved', COALESCE(v_row.current_stock, 0),
    'single_stock', v_pieces
  );
END;
$function$;

REVOKE ALL ON FUNCTION public.add_single_unit_row(uuid, uuid, numeric, text, integer, integer, uuid) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.add_single_unit_row(uuid, uuid, numeric, text, integer, integer, uuid) TO service_role;
