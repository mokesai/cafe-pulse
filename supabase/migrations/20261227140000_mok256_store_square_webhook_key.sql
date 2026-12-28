-- MOK-256: let the platform Square form store a tenant's webhook signature key.
-- Server-only, like the other Square credential functions.
CREATE OR REPLACE FUNCTION public.store_square_webhook_key_internal(
  p_tenant_id UUID,
  p_webhook_signature_key TEXT
) RETURNS VOID AS $$
DECLARE
  v_name TEXT := 'square_webhook_key_' || p_tenant_id::text;
  v_id UUID;
BEGIN
  IF p_webhook_signature_key IS NULL OR btrim(p_webhook_signature_key) = '' THEN
    RAISE EXCEPTION 'webhook signature key is required';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.tenants WHERE id = p_tenant_id) THEN
    RAISE EXCEPTION 'tenant % not found', p_tenant_id;
  END IF;

  SELECT id INTO v_id FROM vault.secrets WHERE name = v_name;
  IF v_id IS NULL THEN
    v_id := vault.create_secret(btrim(p_webhook_signature_key), v_name, 'Square webhook signature key');
  ELSE
    PERFORM vault.update_secret(
      secret_id => v_id,
      new_secret => btrim(p_webhook_signature_key),
      new_name => v_name,
      new_description => 'Square webhook signature key'
    );
  END IF;

  UPDATE public.tenants SET square_webhook_key_vault_id = v_id WHERE id = p_tenant_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, vault;

REVOKE ALL ON FUNCTION public.store_square_webhook_key_internal(uuid, text) FROM PUBLIC, anon, authenticated;
GRANT EXECUTE ON FUNCTION public.store_square_webhook_key_internal(uuid, text) TO service_role;
