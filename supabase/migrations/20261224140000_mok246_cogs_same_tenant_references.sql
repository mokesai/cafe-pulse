-- MOK-246: COGS rows may only reference rows of the same tenant.
--
-- The foreign keys on the COGS recipe tables reference only `id`, so a row of tenant A could
-- point at tenant B's product, sellable, modifier option or inventory item. That leaks B's
-- items into A's recipe costing, lets B's deletes cascade into A's recipes, and lets A's
-- recipe lines block B from deleting an inventory item (ON DELETE RESTRICT).
--
-- This trigger checks each reference on insert, and on update of the referencing column.
-- Existing rows are not re-checked here; scripts/repair-cross-tenant-recipe-lines.ts repairs
-- them.

CREATE OR REPLACE FUNCTION public.enforce_same_tenant_references()
RETURNS trigger
LANGUAGE plpgsql
SET search_path = ''
AS $function$
DECLARE
  i int := 0;
  v_col text;
  v_ref_table text;
  v_ref_id uuid;
  v_ref_tenant uuid;
  v_new jsonb := to_jsonb(NEW);
  v_old jsonb := CASE WHEN TG_OP = 'UPDATE' THEN to_jsonb(OLD) ELSE NULL END;
BEGIN
  -- TG_ARGV holds pairs: referencing column, referenced table.
  WHILE i < TG_NARGS LOOP
    v_col := TG_ARGV[i];
    v_ref_table := TG_ARGV[i + 1];
    i := i + 2;

    v_ref_id := NULLIF(v_new ->> v_col, '')::uuid;
    CONTINUE WHEN v_ref_id IS NULL;
    CONTINUE WHEN TG_OP = 'UPDATE'
      AND (v_old ->> v_col) IS NOT DISTINCT FROM (v_new ->> v_col)
      AND (v_old ->> 'tenant_id') IS NOT DISTINCT FROM (v_new ->> 'tenant_id');

    EXECUTE format('SELECT tenant_id FROM public.%I WHERE id = $1', v_ref_table)
      INTO v_ref_tenant
      USING v_ref_id;

    IF v_ref_tenant IS DISTINCT FROM (v_new ->> 'tenant_id')::uuid THEN
      RAISE EXCEPTION 'cross_tenant_reference: %.% points at a % row of another tenant',
        TG_TABLE_NAME, v_col, v_ref_table
        USING ERRCODE = 'foreign_key_violation';
    END IF;
  END LOOP;
  RETURN NEW;
END;
$function$;

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_sellables;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_sellables
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references('product_id', 'cogs_products');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_product_recipes;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_product_recipes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references('product_id', 'cogs_products');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_product_recipe_lines;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_product_recipe_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references(
    'recipe_id', 'cogs_product_recipes', 'inventory_item_id', 'inventory_items');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_modifier_options;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_modifier_options
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references('modifier_set_id', 'cogs_modifier_sets');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_modifier_option_recipes;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_modifier_option_recipes
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references('modifier_option_id', 'cogs_modifier_options');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_modifier_option_recipe_lines;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_modifier_option_recipe_lines
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references(
    'recipe_id', 'cogs_modifier_option_recipes', 'inventory_item_id', 'inventory_items');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_sellable_recipe_overrides;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_sellable_recipe_overrides
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references('sellable_id', 'cogs_sellables');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_sellable_recipe_override_ops;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_sellable_recipe_override_ops
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references(
    'override_id', 'cogs_sellable_recipe_overrides',
    'target_inventory_item_id', 'inventory_items',
    'new_inventory_item_id', 'inventory_items');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_sellable_aliases;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_sellable_aliases
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references('sellable_id', 'cogs_sellables');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.cogs_sellable_prices;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.cogs_sellable_prices
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references('sellable_id', 'cogs_sellables');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.ai_recipe_estimates;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.ai_recipe_estimates
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references(
    'product_id', 'cogs_products', 'promoted_recipe_id', 'cogs_product_recipes');

DROP TRIGGER IF EXISTS same_tenant_refs ON public.ai_recipe_estimate_batch_items;
CREATE TRIGGER same_tenant_refs BEFORE INSERT OR UPDATE ON public.ai_recipe_estimate_batch_items
  FOR EACH ROW EXECUTE FUNCTION public.enforce_same_tenant_references(
    'batch_id', 'ai_recipe_estimate_batches', 'product_id', 'cogs_products', 'estimate_id', 'ai_recipe_estimates');
