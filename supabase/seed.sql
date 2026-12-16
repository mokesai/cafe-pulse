-- Local development seed. Runs after migrations on `supabase start` (first run)
-- and `supabase db reset`. Creates two tenants with admin accounts whose password
-- is public, so it refuses to run anywhere except the local stack.

DO $$
DECLARE
  v_password constant text := 'TestPassword123!';
  v_little   constant uuid := '00000000-0000-0000-0000-000000000001'; -- created by migration
  v_big      constant uuid := '4fa1cbbe-49ff-4cde-a686-8d34252945b4'; -- same id as hosted dev
  v_supplier uuid;
  v_user     uuid;
  r          record;
BEGIN
  -- The Supabase CLI gives every local stack this well-known secret.
  IF current_setting('app.settings.jwt_secret', true)
     IS DISTINCT FROM 'super-secret-jwt-token-with-at-least-32-characters-long' THEN
    RAISE EXCEPTION 'seed.sql is for local development only';
  END IF;

  INSERT INTO public.tenants (id, slug, name, business_name, square_environment, is_active, status)
  VALUES (v_big, 'bigcafe', 'Big Cafe', 'Big Cafe', 'sandbox', true, 'active')
  ON CONFLICT (slug) DO NOTHING;

  -- The @cafe-pulse.test domain skips MFA (see src/lib/admin/auth.ts).
  FOR r IN
    SELECT * FROM (VALUES
      ('test-owner@cafe-pulse.test',    v_little, 'owner'),
      ('test-admin@cafe-pulse.test',    v_little, 'admin'),
      ('test-staff@cafe-pulse.test',    v_little, 'staff'),
      ('bigcafe-admin@cafe-pulse.test', v_big,    'admin')
    ) AS t(email, tenant_id, role)
  LOOP
    v_user := gen_random_uuid();

    INSERT INTO auth.users (
      instance_id, id, aud, role, email, encrypted_password, email_confirmed_at,
      raw_app_meta_data, raw_user_meta_data, created_at, updated_at,
      confirmation_token, recovery_token, email_change, email_change_token_new
    ) VALUES (
      '00000000-0000-0000-0000-000000000000', v_user, 'authenticated', 'authenticated',
      r.email, extensions.crypt(v_password, extensions.gen_salt('bf')), now(),
      '{"provider":"email","providers":["email"]}', '{}', now(), now(), '', '', '', ''
    );

    INSERT INTO auth.identities (
      id, user_id, provider_id, provider, identity_data, last_sign_in_at, created_at, updated_at
    ) VALUES (
      gen_random_uuid(), v_user, v_user::text, 'email',
      jsonb_build_object('sub', v_user::text, 'email', r.email, 'email_verified', true),
      now(), now(), now()
    );

    INSERT INTO public.tenant_memberships (tenant_id, user_id, role)
    VALUES (r.tenant_id, v_user, r.role);
  END LOOP;

  -- One supplier per tenant with a pack/single pair: two rows sharing a
  -- square_item_id, as described under "Pack-pair invariant" in CLAUDE.md.
  FOR r IN
    SELECT * FROM (VALUES
      (v_little, 'Little Cafe Bakery Supply', 'SEED-LITTLE-CROISSANT'),
      (v_big,    'Big Cafe Bakery Supply',    'SEED-BIG-CROISSANT')
    ) AS t(tenant_id, supplier, square_item_id)
  LOOP
    INSERT INTO public.suppliers (tenant_id, name, is_active)
    VALUES (r.tenant_id, r.supplier, true)
    RETURNING id INTO v_supplier;

    INSERT INTO public.inventory_items
      (tenant_id, supplier_id, square_item_id, item_name, unit_cost, unit_type, pack_size, current_stock)
    VALUES
      (r.tenant_id, v_supplier, r.square_item_id, 'Butter Croissant', 1.55, 'each', 1, 24),
      (r.tenant_id, v_supplier, r.square_item_id, 'Butter Croissant', 1.55, 'each', 4, 0);
  END LOOP;
END $$;
