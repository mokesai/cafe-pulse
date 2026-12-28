-- MOK-256: vault.update_secret's third parameter is the new NAME, not the
-- description. Updating an existing secret renamed it to e.g. 'Square access
-- token for sandbox', and the next tenant's update hit secrets_name_idx.
-- Pass every argument by name so the secret keeps its own name.
CREATE OR REPLACE FUNCTION public.store_square_credentials_internal(
  p_tenant_id UUID,
  p_environment TEXT,
  p_access_token TEXT,
  p_refresh_token TEXT,
  p_merchant_id TEXT,
  p_expires_at TIMESTAMPTZ
) RETURNS VOID AS $$
DECLARE
  v_access_token_name TEXT;
  v_refresh_token_name TEXT;
  v_merchant_id_name TEXT;
  v_access_token_vault_id UUID;
BEGIN
  -- Validate environment parameter
  IF p_environment NOT IN ('sandbox', 'production') THEN
    RAISE EXCEPTION 'Invalid environment: %. Must be sandbox or production.', p_environment;
  END IF;

  -- Construct Vault secret names
  v_access_token_name := 'square_' || p_environment || '_access_token_' || p_tenant_id::text;
  v_refresh_token_name := 'square_' || p_environment || '_refresh_token_' || p_tenant_id::text;
  v_merchant_id_name := 'square_' || p_environment || '_merchant_id_' || p_tenant_id::text;

  -- Check if secrets already exist, update if yes, create if no
  -- Access token
  IF EXISTS (SELECT 1 FROM vault.secrets WHERE name = v_access_token_name) THEN
    PERFORM vault.update_secret(
      secret_id => (SELECT id FROM vault.secrets WHERE name = v_access_token_name),
      new_secret => p_access_token,
      new_name => v_access_token_name,
      new_description => 'Square access token for ' || p_environment
    );
  ELSE
    v_access_token_vault_id := vault.create_secret(
      p_access_token,
      v_access_token_name,
      'Square access token for ' || p_environment
    );
  END IF;

  -- Refresh token
  IF EXISTS (SELECT 1 FROM vault.secrets WHERE name = v_refresh_token_name) THEN
    PERFORM vault.update_secret(
      secret_id => (SELECT id FROM vault.secrets WHERE name = v_refresh_token_name),
      new_secret => p_refresh_token,
      new_name => v_refresh_token_name,
      new_description => 'Square refresh token for ' || p_environment
    );
  ELSE
    PERFORM vault.create_secret(
      p_refresh_token,
      v_refresh_token_name,
      'Square refresh token for ' || p_environment
    );
  END IF;

  -- Merchant ID
  IF EXISTS (SELECT 1 FROM vault.secrets WHERE name = v_merchant_id_name) THEN
    PERFORM vault.update_secret(
      secret_id => (SELECT id FROM vault.secrets WHERE name = v_merchant_id_name),
      new_secret => p_merchant_id,
      new_name => v_merchant_id_name,
      new_description => 'Square merchant ID for ' || p_environment
    );
  ELSE
    PERFORM vault.create_secret(
      p_merchant_id,
      v_merchant_id_name,
      'Square merchant ID for ' || p_environment
    );
  END IF;

  -- Update tenants table
  UPDATE tenants
  SET
    square_environment = p_environment,
    square_merchant_id = p_merchant_id,
    square_token_expires_at = p_expires_at,
    square_access_token_vault_id = (SELECT id FROM vault.secrets WHERE name = v_access_token_name)
    -- The webhook signature key is kept: re-saving credentials must not drop it.
  WHERE id = p_tenant_id;
END;
$$ LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, vault;
