# Database schema

<!-- GENERATED FILE. Do not edit by hand: run `npm run db:schema-doc`. -->

Every table, view and function in the `public` schema, generated from a database built from
`supabase/migrations/`. The migrations are the source of truth; this file is a readable snapshot of them.

- **Migrations applied:** 132 (latest `20261223130000`)
- **Contents:** 76 tables, 2 views, 44 functions
- **Tenant-scoped:** 74 of 76 tables have a `tenant_id` column (the exceptions are `tenants` and `profiles`)
- **Row-level security:** enabled on 76 of 76 tables
- Supabase's own schemas (`auth`, `storage`, …) are not included.

## Keeping this file current

This file is generated. Do not edit it by hand: change the schema with a migration, then regenerate
it. The CI check that fails a pull request with an out-of-date copy is not built yet (step 3), so until
then, keeping it current depends on running the script.

### 1. The generator script

`scripts/generate-schema-doc.mjs`, run with `npm run db:schema-doc`. It is plain Node, like the other
scripts, and uses the `pg` package the app already depends on. The script:

1. Connects to the **local** database only: `postgresql://postgres:postgres@127.0.0.1:54322/postgres`, or
   `DATABASE_URL` when set. It refuses any host other than `127.0.0.1`/`localhost`, so it can never read
   a hosted project.
2. Runs one read-only query against the Postgres catalog (`pg_class`, `pg_attribute`, `pg_constraint`,
   `pg_index`, `pg_proc`) for the `public` schema: tables, columns, types, nullability, defaults,
   primary, foreign and unique keys, unique indexes, row-level security, views, functions, and `COMMENT`s.
3. Writes this file with a fixed layout: tables grouped by area, then sorted by a fixed list, columns in
   table order. It includes no timestamps, so running it twice on the same schema gives an identical
   file, which is what makes the CI check possible.
4. Exits with an error when a table has no area assigned, so a new table cannot be left out silently.

**Descriptions** come from the database: `COMMENT ON TABLE` and `COMMENT ON COLUMN` in migrations. They
are not stored in the script, so regenerating never loses them. Tables marked † below have no comment
yet; their description is temporary text in the script, and should move into a migration such as:

```sql
COMMENT ON TABLE public.orders IS 'Customer orders placed through the site';
```

### 2. Running it locally

After adding or pulling a migration:

```bash
npx --yes supabase@2.122.1 migration up --local   # or: docker/dev.sh reset
npm run db:schema-doc
```

`2.122.1` is the Supabase CLI version pinned in `package-lock.json`, the one `docker/dev.sh`
uses; it is filled in when the doc is regenerated. Another version may fail on your local database.

The script needs the project's packages on your machine (`npm ci --legacy-peer-deps`). With the Docker
setup they are installed only inside the image, so install them once before the first run.

Commit `doc/DATABASE_SCHEMA.md` in the same pull request as the migration.

### 3. The CI check (not built yet)

To build: add a `schema-doc` job to `.github/workflows/test.yml`. It builds a throwaway database from
the migrations in the pull request, regenerates the file, and fails if it differs from the committed
one. This job is a proposal and has not been run yet:

```yaml
schema-doc:
  runs-on: ubuntu-latest
  steps:
    - uses: actions/checkout@v4
    - uses: actions/setup-node@v4
      with: { node-version: 22, cache: npm }
    - run: npm ci --legacy-peer-deps
    - name: Start a local database from the migrations
      run: |
        VERSION="$(node -p "require('./package-lock.json').packages['node_modules/supabase'].version")"
        npx --yes "supabase@$VERSION" start --exclude studio,postgres-meta,logflare,vector,imgproxy,edge-runtime,mailpit
    - run: npm run db:schema-doc
    - name: Fail if the committed file is out of date
      run: git diff --exit-code doc/DATABASE_SCHEMA.md || (echo "Run npm run db:schema-doc and commit the result." && exit 1)
```

It uses the CLI version pinned in `package-lock.json`, as `docker/dev.sh` does, so CI builds the same
Postgres as local development, and it starts the same services. The migrations, not seed data, decide
the schema, so the seed that `start` loads does not affect the result. It never touches the hosted dev
or production projects. To make it blocking, add the job to the required checks for `staging` in
branch protection.

## Tables by area

† = no description in the database yet (see above).

### Tenants and users

| Table | Purpose | Tenant-scoped |
|---|---|---|
| [`tenants`](#tenants) | Tenant registry | no |
| [`tenant_memberships`](#tenant_memberships) | Maps users to tenants with role-based access control | yes |
| [`tenant_pending_invites`](#tenant_pending_invites) | Invitations to join a tenant that have not been accepted † | yes |
| [`platform_admins`](#platform_admins) | Platform super-admins who can manage all tenants | yes |
| [`profiles`](#profiles) | Profile for each signed-in user (name, phone, role); one row per auth user † | no |
| [`user_addresses`](#user_addresses) | Saved customer addresses † | yes |
| [`user_favorites`](#user_favorites) | Customer favorite menu items † | yes |
| [`credential_audit_log`](#credential_audit_log) | Log of actions on stored credentials (such as Square tokens) † | yes |
| [`notifications`](#notifications) | In-app notifications for a user † | yes |
| [`site_settings`](#site_settings) | Customer site switches, such as maintenance mode † | yes |

### Customer orders

| Table | Purpose | Tenant-scoped |
|---|---|---|
| [`orders`](#orders) | Customer orders placed through the site † | yes |
| [`order_items`](#order_items) | Line items of a customer order † | yes |

### Square menu and sales

| Table | Purpose | Tenant-scoped |
|---|---|---|
| [`square_menu_items`](#square_menu_items) | Square catalog items, synced from Square † | yes |
| [`square_menu_item_variations`](#square_menu_item_variations) | Square item variations (sizes, etc.) with prices † | yes |
| [`square_menu_categories`](#square_menu_categories) | Square catalog categories, synced from Square † | yes |
| [`square_menu_item_categories`](#square_menu_item_categories) | Links Square menu items to their categories † | yes |
| [`square_menu_sync_state`](#square_menu_sync_state) | When the Square menu was last synced, and the result † | yes |
| [`sales_transactions`](#sales_transactions) | Square orders imported for inventory reconciliation | yes |
| [`sales_transaction_items`](#sales_transaction_items) | Line items from Square orders with inventory impact classification | yes |
| [`webhook_events`](#webhook_events) | Stores webhook events from Square and other services for audit trail and duplicate prevention | yes |
| [`square_webhook_jobs`](#square_webhook_jobs) | MOK-106: Square webhook events waiting for, or finished with, background processing | yes |

### Inventory

| Table | Purpose | Tenant-scoped |
|---|---|---|
| [`inventory_items`](#inventory_items) | Tracks stock levels and details for all cafe inventory items | yes |
| [`inventory_locations`](#inventory_locations) | Storage locations (walk-in, dry storage, etc.) † | yes |
| [`inventory_unit_types`](#inventory_unit_types) | Units of measure (each, lb, oz, etc.) † | yes |
| [`inventory_settings`](#inventory_settings) | Per-tenant inventory defaults and alert thresholds † | yes |
| [`stock_movements`](#stock_movements) | Audit trail for all inventory quantity changes | yes |
| [`inventory_item_cost_history`](#inventory_item_cost_history) | Every change to an inventory item's unit cost, and its source † | yes |
| [`inventory_valuations`](#inventory_valuations) | Inventory valuation snapshots for a COGS period (qty, unit cost, extended value) | yes |
| [`inventory_sales_sync_runs`](#inventory_sales_sync_runs) | Tracks Square sales sync executions and cursors | yes |
| [`low_stock_alerts`](#low_stock_alerts) | Automated alerts when stock falls below thresholds | yes |
| [`recipe_ingredients`](#recipe_ingredients) | Ingredient usage tracking for finished products | yes |

### Suppliers and purchase orders

| Table | Purpose | Tenant-scoped |
|---|---|---|
| [`suppliers`](#suppliers) | Vendor information and payment terms | yes |
| [`supplier_item_aliases`](#supplier_item_aliases) | Learned mappings from supplier invoice line item descriptions to internal inventory items | yes |
| [`supplier_email_templates`](#supplier_email_templates) | Email templates used when sending purchase orders to a supplier † | yes |
| [`supplier_invoice_templates`](#supplier_invoice_templates) | AI parsing templates customized per supplier | yes |
| [`purchase_orders`](#purchase_orders) | Purchase orders sent to suppliers | yes |
| [`purchase_order_items`](#purchase_order_items) | Line items of a purchase order (ordered vs received) † | yes |
| [`purchase_order_receipts`](#purchase_order_receipts) | Each receiving event against a purchase order line † | yes |
| [`purchase_order_attachments`](#purchase_order_attachments) | Files attached to a purchase order † | yes |
| [`purchase_order_status_history`](#purchase_order_status_history) | Every status change of a purchase order † | yes |

### Invoices

| Table | Purpose | Tenant-scoped |
|---|---|---|
| [`invoices`](#invoices) | Stores uploaded supplier invoices and AI parsing results | yes |
| [`invoice_items`](#invoice_items) | Individual line items parsed from invoices with matching data | yes |
| [`invoice_import_sessions`](#invoice_import_sessions) | Tracks user import sessions and review progress | yes |
| [`invoice_exceptions`](#invoice_exceptions) | Invoice pipeline exceptions requiring human review | yes |
| [`invoice_variance_history`](#invoice_variance_history) | MOK-122: permanent record of every variance encountered by the invoice pipeline | yes |
| [`order_invoice_matches`](#order_invoice_matches) | Links invoices to purchase orders with confidence scoring | yes |

### COGS (cost of goods sold)

| Table | Purpose | Tenant-scoped |
|---|---|---|
| [`cogs_periods`](#cogs_periods) | Defines reporting periods for COGS computations and period close workflow | yes |
| [`cogs_reports`](#cogs_reports) | Stored periodic COGS results for closed periods (bookkeeping/audit) | yes |
| [`cogs_products`](#cogs_products) | Square ITEM catalog records used for base recipes (theoretical COGS) | yes |
| [`cogs_product_recipes`](#cogs_product_recipes) | Versioned, effective-dated base recipes at the product level | yes |
| [`cogs_product_recipe_lines`](#cogs_product_recipe_lines) | Ingredient lines for a product recipe † | yes |
| [`cogs_sellables`](#cogs_sellables) | Square ITEM_VARIATION catalog records used as sellables in theoretical COGS | yes |
| [`cogs_sellable_aliases`](#cogs_sellable_aliases) | Maps old or alternate Square variation IDs to a sellable, with validity dates † | yes |
| [`cogs_sellable_recipe_overrides`](#cogs_sellable_recipe_overrides) | Versioned, effective-dated sellable overrides expressed as diff operations | yes |
| [`cogs_sellable_recipe_override_ops`](#cogs_sellable_recipe_override_ops) | Individual add/remove/replace/scale steps of a sellable override † | yes |
| [`cogs_modifier_sets`](#cogs_modifier_sets) | Square modifier lists used to organize modifier options for theoretical COGS add-ons | yes |
| [`cogs_modifier_options`](#cogs_modifier_options) | Square modifier options used as add-ons in theoretical COGS | yes |
| [`cogs_modifier_option_recipes`](#cogs_modifier_option_recipes) | Versioned, effective-dated recipes attached to a modifier option | yes |
| [`cogs_modifier_option_recipe_lines`](#cogs_modifier_option_recipe_lines) | Ingredient lines for a modifier option recipe | yes |
| [`ai_recipe_estimates`](#ai_recipe_estimates) | AI-suggested recipe for a product, awaiting or after human review † | yes |
| [`ai_recipe_estimate_batches`](#ai_recipe_estimate_batches) | A request to estimate recipes for many products at once † | yes |
| [`ai_recipe_estimate_batch_items`](#ai_recipe_estimate_batch_items) | One product within an AI recipe-estimate batch, with its status † | yes |
| [`ai_cogs_daily_summaries`](#ai_cogs_daily_summaries) | Daily COGS figures (periodic and theoretical) computed for AI summaries † | yes |

### Kitchen Display System (KDS)

| Table | Purpose | Tenant-scoped |
|---|---|---|
| [`kds_screens`](#kds_screens) | Draft KDS screens (grid size, theme, Square menu) † | yes |
| [`kds_grid_boxes`](#kds_grid_boxes) | Draft layout boxes on a KDS screen grid † | yes |
| [`kds_published_screens`](#kds_published_screens) | Published copy of KDS screens, shown on the displays † | yes |
| [`kds_published_grid_boxes`](#kds_published_grid_boxes) | Published copy of KDS grid boxes, shown on the displays † | yes |
| [`kds_aesthetic_images`](#kds_aesthetic_images) | Decorative images available to KDS screens † | yes |
| [`kds_display_overrides`](#kds_display_overrides) | Per-item KDS display changes: alternate name, image, or hidden † | yes |
| [`kds_devices`](#kds_devices) | Registered KDS Raspberry Pi devices with heartbeat monitoring | yes |
| [`tenant_kds_layouts`](#tenant_kds_layouts) | Per-tenant KDS screen layout JSON with draft/publish support | yes |
| [`tenant_kds_sheets`](#tenant_kds_sheets) | Tracks Google Spreadsheet references per tenant for KDS menu configuration | yes |
| [`kds_categories`](#kds_categories) | DEPRECATED — KDS v2 schema (phase 7 cutover, MOK-160) | yes |
| [`kds_menu_items`](#kds_menu_items) | DEPRECATED — KDS v2 schema (phase 7 cutover, MOK-160) | yes |
| [`kds_images`](#kds_images) | DEPRECATED — KDS v2 schema (phase 7 cutover, MOK-160) | yes |
| [`kds_settings`](#kds_settings) | DEPRECATED — KDS v2 schema (phase 7 cutover, MOK-160) | yes |

## Table details

### Tenants and users

#### tenants

Tenant registry. Default tenant: littlecafe (id: 00000000-0000-0000-0000-000000000001)

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK. Primary key, auto-generated UUID |
| `slug` | text | no |  | URL-friendly unique identifier for the tenant (e.g., "little-cafe-denver") |
| `name` | text | no |  | Display name for the tenant |
| `business_name` | text | no |  | Legal/official business name |
| `business_address` | text | yes |  | Physical address of the business |
| `business_phone` | text | yes |  | Business phone number |
| `business_email` | text | yes |  | Business contact email |
| `business_hours` | jsonb | yes |  | JSON object describing operating hours |
| `square_application_id` | text | yes |  | Square application ID for this tenant |
| `square_access_token` | text | yes |  | Square access token (sensitive - exclude from public queries) |
| `square_location_id` | text | yes |  | Square location ID for this tenant |
| `square_environment` | text | yes | `'sandbox'::text` | Square environment: sandbox or production |
| `square_merchant_id` | text | yes |  | Square merchant ID |
| `square_webhook_signature_key` | text | yes |  | Square webhook signature key for verifying webhook payloads |
| `email_sender_name` | text | yes |  | Name used in outbound emails |
| `email_sender_address` | text | yes |  | Email address used as sender for outbound emails |
| `is_active` | boolean | yes | `true` | Whether the tenant is active. Inactive tenants are hidden from public queries. |
| `features` | jsonb | yes | `'{}'::jsonb` | JSON object of feature flags for this tenant |
| `created_at` | timestamp with time zone | yes | `now()` | Timestamp when the tenant was created |
| `updated_at` | timestamp with time zone | yes | `now()` | Timestamp when the tenant was last updated (auto-maintained by trigger) |
| `square_access_token_vault_id` | uuid | yes |  | → `vault.secrets.id` |
| `square_webhook_key_vault_id` | uuid | yes |  | → `vault.secrets.id` |
| `logo_url` | text | yes |  | URL to tenant logo image for email templates, site header, and admin panel. Nullable until configured. |
| `primary_color` | text | yes |  | Primary brand color as hex code (e.g., #f59e0b). Used for buttons, headers, and email templates. Nullable with sensible defaults. |
| `secondary_color` | text | yes |  | Secondary brand color as hex code (e.g., #0f172a). Used for text, accents, and borders. Nullable with sensible defaults. |
| `status` | tenant_status | no | `'trial'::tenant_status` | Current lifecycle status of tenant |
| `status_changed_at` | timestamp with time zone | no | `now()` | Timestamp of last status change |
| `trial_expires_at` | timestamp with time zone | yes |  | When trial period expires (auto-set on creation) |
| `trial_days` | integer | yes | `14` | Length of trial period in days (default 14) |
| `deleted_at` | timestamp with time zone | yes |  | Soft delete timestamp. NULL = active, NOT NULL = deleted (30-day retention) |
| `square_token_expires_at` | timestamp with time zone | yes |  |  |
| `invoice_no_po_match_behavior` | text | no | `'always_create'::text` | Pipeline behavior when no matching purchase order is found for an invoice. |
| `invoice_price_variance_threshold_pct` | integer | no | `10` | Percent unit price change that triggers a price_variance exception. Default: 10%. |
| `invoice_total_variance_threshold_pct` | integer | no | `5` | Percent invoice total vs PO total difference that triggers a quantity_variance exception. Default: 5%. |
| `invoice_match_confidence_threshold_pct` | integer | no | `85` | Minimum item match confidence (0–100) for auto-acceptance without exception. Default: 85%. |
| `invoice_vision_confidence_threshold_pct` | integer | no | `60` | Minimum Vision extraction confidence (0–100) below which a low_extraction_confidence exception is created. Default: 60%. |
| `target_cogs_percentage_pct` | integer | no | `30` | MOK-173: target food-cost (COGS) as a percentage of sales. Drives the dashboard good/bad signal (COGS% at or below target = good). Default 30. |

- **Unique:** (slug)

#### tenant_memberships

Maps users to tenants with role-based access control

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK. Unique membership identifier |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade). Reference to the tenant |
| `user_id` | uuid | no |  | → `auth.users.id` (cascade). Reference to the auth user |
| `role` | text | no | `'customer'::text` | User role within the tenant: owner, admin, staff, or customer |
| `created_at` | timestamp with time zone | yes | `now()` | When the membership was created |
| `deleted_at` | timestamp with time zone | yes |  |  |

- **Unique:** (tenant_id, user_id)

#### tenant_pending_invites

Invitations to join a tenant that have not been accepted †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `invited_email` | text | no |  |  |
| `role` | text | no | `'owner'::text` |  |
| `invited_at` | timestamp with time zone | no | `now()` |  |
| `deleted_at` | timestamp with time zone | yes |  |  |
| `invited_by` | uuid | yes |  | → `auth.users.id` |

#### platform_admins

Platform super-admins who can manage all tenants

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `user_id` | uuid | no |  | → `auth.users.id` (cascade). Reference to auth.users - one platform admin entry per user |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `created_by` | uuid | yes |  | → `auth.users.id`. User who granted platform admin access (null for bootstrap) |
| `role` | text | no | `'super_admin'::text` | Admin role: super_admin (all tenants) or tenant_admin (scoped to tenant_id) |
| `tenant_id` | uuid | yes |  | → `tenants.id` (cascade). Scoped tenant for tenant_admin role. NULL for super_admin. |

- **Unique index** `idx_platform_admins_user_tenant`: (user_id, COALESCE(tenant_id, '00000000-0000-0000-0000-000000000000'::uuid))

#### profiles

Profile for each signed-in user (name, phone, role); one row per auth user †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no |  | PK. → `auth.users.id` (cascade) |
| `email` | text | yes |  |  |
| `full_name` | text | yes |  |  |
| `phone` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `role` | text | yes | `'customer'::text` |  |

#### user_addresses

Saved customer addresses †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `user_id` | uuid | no |  | → `auth.users.id` (cascade) |
| `label` | text | no | `'Home'::text` |  |
| `street_address` | text | no |  |  |
| `city` | text | no |  |  |
| `state` | text | no |  |  |
| `zip_code` | text | no |  |  |
| `is_default` | boolean | yes | `false` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### user_favorites

Customer favorite menu items †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `user_id` | uuid | no |  | → `auth.users.id` (cascade) |
| `square_item_id` | text | no |  |  |
| `item_name` | text | no |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (user_id, square_item_id)

#### credential_audit_log

Log of actions on stored credentials (such as Square tokens) †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` |
| `user_id` | uuid | yes |  | → `auth.users.id` |
| `action` | text | no |  |  |
| `credential_type` | text | no |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |

#### notifications

In-app notifications for a user †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `user_id` | uuid | no |  | → `auth.users.id` (cascade) |
| `title` | character varying(255) | no |  |  |
| `message` | text | no |  |  |
| `type` | character varying(50) | no | `'info'::character varying` |  |
| `read` | boolean | no | `false` |  |
| `action_url` | character varying(500) | yes |  |  |
| `data` | jsonb | yes |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### site_settings

Customer site switches, such as maintenance mode †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `is_customer_app_live` | boolean | no | `true` |  |
| `maintenance_title` | text | yes | `'We''re brewing something new!'::text` |  |
| `maintenance_message` | text | yes | `'Our digital cafe is currently under construction. Check back soon for a fresh experience.'::text` |  |
| `maintenance_cta_label` | text | yes | `'Visit our Contact Page'::text` |  |
| `maintenance_cta_href` | text | yes | `'/contact'::text` |  |
| `updated_by` | uuid | yes |  | → `profiles.id` |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |
| `id` | uuid | no | `gen_random_uuid()` | PK |

- **Unique:** (tenant_id)

### Customer orders

#### orders

Customer orders placed through the site †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `user_id` | uuid | yes |  | → `auth.users.id` (cascade) |
| `square_order_id` | text | yes |  |  |
| `total_amount` | integer | no |  |  |
| `tax_amount` | integer | yes | `0` |  |
| `status` | text | no | `'pending'::text` |  |
| `payment_status` | text | no | `'pending'::text` |  |
| `customer_email` | text | yes |  |  |
| `customer_phone` | text | yes |  |  |
| `special_instructions` | text | yes |  |  |
| `pickup_time` | timestamp with time zone | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### order_items

Line items of a customer order †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `order_id` | uuid | no |  | → `orders.id` (cascade) |
| `square_item_id` | text | no |  |  |
| `item_name` | text | no |  |  |
| `quantity` | integer | no | `1` |  |
| `unit_price` | integer | no |  |  |
| `total_price` | integer | no |  |  |
| `variations` | jsonb | yes | `'{}'::jsonb` |  |
| `modifiers` | jsonb | yes | `'{}'::jsonb` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

### Square menu and sales

#### square_menu_items

Square catalog items, synced from Square †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `tenant_id` | uuid | no |  |  |
| `id` | text | no |  |  |
| `name` | text | no |  |  |
| `description` | text | yes |  |  |
| `image_url` | text | yes |  |  |
| `square_version` | bigint | no |  |  |
| `raw_json` | jsonb | yes |  |  |
| `is_deleted` | boolean | no | `false` |  |
| `updated_at` | timestamp with time zone | no |  |  |

- **Primary key:** (tenant_id, id)

#### square_menu_item_variations

Square item variations (sizes, etc.) with prices †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `tenant_id` | uuid | no |  |  |
| `id` | text | no |  |  |
| `item_id` | text | no |  |  |
| `name` | text | yes |  |  |
| `price_cents` | bigint | yes |  |  |
| `ordinal` | bigint | yes |  |  |
| `is_deleted` | boolean | no | `false` |  |
| `updated_at` | timestamp with time zone | no |  |  |

- **Primary key:** (tenant_id, id)
- **Foreign key:** (tenant_id, item_id) → `square_menu_items` (tenant_id, id), cascade

#### square_menu_categories

Square catalog categories, synced from Square †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `tenant_id` | uuid | no |  |  |
| `id` | text | no |  |  |
| `name` | text | no |  |  |
| `is_top_level` | boolean | no |  |  |
| `parent_id` | text | yes |  |  |
| `ordinal` | bigint | yes |  |  |
| `channels` | text[] | no | `'{}'::text[]` |  |
| `online_visibility` | boolean | yes |  |  |
| `square_version` | bigint | no |  |  |
| `raw_json` | jsonb | yes |  |  |
| `is_deleted` | boolean | no | `false` |  |
| `updated_at` | timestamp with time zone | no |  |  |

- **Primary key:** (tenant_id, id)

#### square_menu_item_categories

Links Square menu items to their categories †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `tenant_id` | uuid | no |  |  |
| `item_id` | text | no |  |  |
| `category_id` | text | no |  |  |
| `ordinal` | bigint | no |  |  |

- **Primary key:** (tenant_id, item_id, category_id)

#### square_menu_sync_state

When the Square menu was last synced, and the result †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `tenant_id` | uuid | no |  | PK |
| `last_synced_at` | timestamp with time zone | yes |  |  |
| `last_run_status` | text | yes |  |  |
| `last_error` | text | yes |  |  |

#### sales_transactions

Square orders imported for inventory reconciliation

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `square_order_id` | text | no |  |  |
| `location_id` | text | no |  |  |
| `order_number` | text | yes |  |  |
| `tender_total_money` | numeric(12,2) | yes |  |  |
| `tender_currency` | text | yes |  |  |
| `tender_type` | text | yes |  |  |
| `customer_name` | text | yes |  |  |
| `ordered_at` | timestamp with time zone | no |  |  |
| `synced_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `sync_run_id` | uuid | yes |  | → `inventory_sales_sync_runs.id` (set null) |
| `raw_payload` | jsonb | no |  |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (square_order_id)

#### sales_transaction_items

Line items from Square orders with inventory impact classification

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `transaction_id` | uuid | no |  | → `sales_transactions.id` (cascade) |
| `inventory_item_id` | uuid | yes |  | → `inventory_items.id` (set null) |
| `square_catalog_object_id` | text | no |  |  |
| `name` | text | no |  |  |
| `quantity` | numeric(12,3) | no |  |  |
| `impact_type` | text | no |  |  |
| `impact_reason` | text | yes |  |  |
| `unit` | text | yes |  |  |
| `metadata` | jsonb | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### webhook_events

Stores webhook events from Square and other services for audit trail and duplicate prevention

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `event_id` | text | no |  |  |
| `event_type` | text | no |  |  |
| `merchant_id` | text | yes |  |  |
| `event_data` | jsonb | no |  |  |
| `sync_result` | jsonb | yes |  |  |
| `processed_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique index** `webhook_events_tenant_event_key`: (tenant_id, event_id)

#### square_webhook_jobs

MOK-106: Square webhook events waiting for, or finished with, background processing. status=dead is the dead-letter record.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `event_id` | text | no |  |  |
| `event_type` | text | no |  |  |
| `payload` | jsonb | no |  |  |
| `status` | text | no | `'pending'::text` |  |
| `attempts` | integer | no | `0` |  |
| `max_attempts` | integer | no | `6` |  |
| `next_attempt_at` | timestamp with time zone | no | `now()` |  |
| `locked_at` | timestamp with time zone | yes |  |  |
| `last_error` | text | yes |  |  |
| `result` | jsonb | yes |  |  |
| `received_at` | timestamp with time zone | no | `now()` |  |
| `completed_at` | timestamp with time zone | yes |  |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |

- **Unique:** (tenant_id, event_id)

### Inventory

#### inventory_items

Tracks stock levels and details for all cafe inventory items

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `square_item_id` | text | no |  |  |
| `item_name` | text | no |  |  |
| `current_stock` | numeric(14,4) | no | `0` |  |
| `minimum_threshold` | integer | no | `5` |  |
| `reorder_point` | integer | no | `10` |  |
| `unit_cost` | numeric(12,4) | yes | `0` | Per-individual-unit cost. NUMERIC(12,4) so per-pack invoice writes (invoice_unit_price ÷ pack_size) preserve 4 decimal places of precision. Display layer should still default to 2dp. |
| `unit_type` | text | no | `'each'::text` |  |
| `is_ingredient` | boolean | yes | `false` |  |
| `supplier_id` | uuid | yes |  | → `suppliers.id` (set null) |
| `location` | text | yes | `'main'::text` |  |
| `notes` | text | yes |  |  |
| `last_restocked_at` | timestamp with time zone | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `auto_decrement` | boolean | yes | `false` |  |
| `item_type` | text | yes | `'ingredient'::text` |  |
| `deleted_at` | timestamp with time zone | yes |  |  |
| `pack_size` | numeric | no | `1` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |
| `package_label` | text | yes |  | MOK-170: free-form discriminator distinguishing multiple supplier products that share the same square_item_id and pack_size (e.g. a standalone case vs a variety-pack-derived row). NULL = the default/unlabeled packaging. |
| `package_cost` | numeric(12,4) | yes |  | MOK-171: canonical pack/case price as entered by the operator. unit_cost is the derived per-unit value (round(package_cost / pack_size, 4)). Kept consistent with unit_cost by the inventory API. |
| `square_catalog_item_id` | text | yes |  | Square ITEM id this inventory row belongs to (MOK-255). Shared by pack and single rows. |
| `square_variation_id` | text | yes |  | Square ITEM_VARIATION id whose stock this row tracks (MOK-255). Shared by pack and single rows. |
| `content_qty` | numeric(12,4) | yes |  | Amount one stock unit holds, in content_unit (e.g. 750 for a 750 ml bottle). Used to convert recipe amounts into stock units. |
| `content_unit` | text | yes |  | Unit of content_qty: lb, oz, gallon, liter or ml. |

- **Unique index** `inventory_items_tenant_supplier_square_pack_label_unique`: (tenant_id, supplier_id, square_item_id, pack_size, COALESCE(package_label, ''::text)) where `square_item_id IS NOT NULL`

#### inventory_locations

Storage locations (walk-in, dry storage, etc.) †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `name` | text | no |  |  |
| `description` | text | yes |  |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (name)

#### inventory_unit_types

Units of measure (each, lb, oz, etc.) †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `name` | text | no |  |  |
| `symbol` | text | no |  |  |
| `category` | text | no | `'Count'::text` |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, symbol)

#### inventory_settings

Per-tenant inventory defaults and alert thresholds †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `global_low_stock_threshold` | integer | no | `10` |  |
| `global_critical_stock_threshold` | integer | no | `5` |  |
| `default_reorder_point_multiplier` | numeric(4,2) | no | `2.0` |  |
| `auto_create_alerts` | boolean | yes | `true` |  |
| `alert_email_notifications` | boolean | yes | `false` |  |
| `alert_email` | text | yes |  |  |
| `default_unit_type` | text | no | `'each'::text` |  |
| `default_location` | text | no | `'main'::text` |  |
| `currency` | text | no | `'USD'::text` |  |
| `enable_barcode_scanning` | boolean | yes | `false` |  |
| `enable_expiry_tracking` | boolean | yes | `false` |  |
| `require_purchase_orders` | boolean | yes | `false` |  |
| `auto_update_costs` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### stock_movements

Audit trail for all inventory quantity changes

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `inventory_item_id` | uuid | no |  | → `inventory_items.id` (cascade) |
| `movement_type` | text | no |  |  |
| `quantity_change` | numeric(14,4) | no |  |  |
| `previous_stock` | numeric(14,4) | no |  |  |
| `new_stock` | numeric(14,4) | no |  |  |
| `unit_cost` | numeric(10,2) | yes |  |  |
| `reference_id` | text | yes |  |  |
| `notes` | text | yes |  |  |
| `created_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |
| `sales_transaction_item_id` | uuid | yes |  | → `sales_transaction_items.id` (set null). The sale line that caused this movement (MOK-179). With inventory_item_id it is unique per tenant, so a sale is never deducted twice. |

- **Unique index** `stock_movements_sale_line_item_uniq`: (tenant_id, sales_transaction_item_id, inventory_item_id) where `sales_transaction_item_id IS NOT NULL`

#### inventory_item_cost_history

Every change to an inventory item's unit cost, and its source †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `inventory_item_id` | uuid | no |  | → `inventory_items.id` (cascade) |
| `previous_unit_cost` | numeric | yes |  |  |
| `new_unit_cost` | numeric | no |  |  |
| `pack_size` | numeric | yes | `1` |  |
| `source` | text | no |  |  |
| `source_ref` | uuid | yes |  |  |
| `notes` | text | yes |  |  |
| `changed_by` | uuid | yes |  |  |
| `changed_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |
| `fee_amount` | numeric(10,4) | yes |  | For source=invoice_fee rows: the raw fee amount allocated to this inventory item from the invoice. |

#### inventory_valuations

Inventory valuation snapshots for a COGS period (qty, unit cost, extended value)

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `period_id` | uuid | no |  | → `cogs_periods.id` (cascade) |
| `inventory_item_id` | uuid | no |  | → `inventory_items.id` (cascade) |
| `qty_on_hand` | numeric(12,3) | no | `0` |  |
| `unit_cost` | numeric(12,4) | no | `0` |  |
| `value` | numeric(12,2) | no | `0` |  |
| `method` | text | no | `'wac'::text` |  |
| `computed_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (period_id, inventory_item_id)

#### inventory_sales_sync_runs

Tracks Square sales sync executions and cursors

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `started_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `finished_at` | timestamp with time zone | yes |  |  |
| `status` | text | no | `'pending'::text` |  |
| `square_cursor` | text | yes |  |  |
| `last_synced_at` | timestamp with time zone | yes |  |  |
| `orders_processed` | integer | no | `0` |  |
| `auto_decrements` | integer | no | `0` |  |
| `manual_pending` | integer | no | `0` |  |
| `error_message` | text | yes |  |  |
| `created_by` | uuid | yes |  | → `profiles.id` (set null) |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### low_stock_alerts

Automated alerts when stock falls below thresholds

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `inventory_item_id` | uuid | no |  | → `inventory_items.id` (cascade) |
| `alert_level` | text | no |  |  |
| `stock_level` | integer | no |  |  |
| `threshold_level` | integer | no |  |  |
| `is_acknowledged` | boolean | yes | `false` |  |
| `acknowledged_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `acknowledged_at` | timestamp with time zone | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### recipe_ingredients

Ingredient usage tracking for finished products

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `finished_item_id` | uuid | no |  | → `inventory_items.id` (cascade) |
| `ingredient_item_id` | uuid | no |  | → `inventory_items.id` (cascade) |
| `quantity_used` | numeric(10,4) | no |  |  |
| `unit_type` | text | no | `'each'::text` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (finished_item_id, ingredient_item_id)

### Suppliers and purchase orders

#### suppliers

Vendor information and payment terms

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `name` | text | no |  |  |
| `contact_person` | text | yes |  |  |
| `email` | text | yes |  |  |
| `phone` | text | yes |  |  |
| `address` | text | yes |  |  |
| `payment_terms` | text | yes |  |  |
| `notes` | text | yes |  |  |
| `is_active` | boolean | yes | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, name)

#### supplier_item_aliases

Learned mappings from supplier invoice line item descriptions to internal inventory items. Written automatically by the invoice pipeline (source=auto) or manually by admins (source=manual). Checked before fuzzy matching on each new invoice.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `supplier_id` | uuid | no |  | → `suppliers.id` (cascade) |
| `supplier_description` | text | no |  |  |
| `inventory_item_id` | uuid | no |  | → `inventory_items.id` (cascade) |
| `confidence` | numeric(4,3) | no | `0.0` |  |
| `source` | text | no | `'auto'::text` |  |
| `use_count` | integer | no | `0` |  |
| `last_seen_invoice_id` | uuid | yes |  | → `invoices.id` (set null) |
| `last_seen_at` | timestamp with time zone | yes |  |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |

- **Unique:** (tenant_id, supplier_id, supplier_description)

#### supplier_email_templates

Email templates used when sending purchase orders to a supplier †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `supplier_id` | uuid | no |  | → `suppliers.id` (cascade) |
| `template_type` | text | no | `'purchase_order'::text` |  |
| `subject_template` | text | no |  |  |
| `body_template` | text | no |  |  |
| `created_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (supplier_id, template_type)

#### supplier_invoice_templates

AI parsing templates customized per supplier

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `supplier_id` | uuid | yes |  | → `suppliers.id` (cascade) |
| `template_name` | character varying(100) | no |  |  |
| `template_version` | character varying(20) | yes | `'1.0'::character varying` |  |
| `is_active` | boolean | yes | `true` |  |
| `format_config` | jsonb | no | `'{}'::jsonb` | AI prompt configuration for this supplier |
| `parsing_rules` | jsonb | no | `'{}'::jsonb` |  |
| `package_mappings` | jsonb | no | `'{}'::jsonb` |  |
| `item_matching_rules` | jsonb | no | `'{}'::jsonb` |  |
| `default_unit_conversions` | jsonb | no | `'{}'::jsonb` |  |
| `usage_count` | integer | yes | `0` |  |
| `last_used_at` | timestamp with time zone | yes |  |  |
| `success_rate` | numeric(3,2) | yes | `0` |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `created_by` | uuid | yes |  | → `auth.users.id` |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (supplier_id, template_name)

#### purchase_orders

Purchase orders sent to suppliers

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `supplier_id` | uuid | no |  | → `suppliers.id` (set null) |
| `order_number` | text | yes |  |  |
| `status` | text | no | `'draft'::text` |  |
| `order_date` | date | no | `CURRENT_DATE` |  |
| `expected_delivery_date` | date | yes |  |  |
| `actual_delivery_date` | date | yes |  |  |
| `total_amount` | numeric(10,2) | yes | `0` |  |
| `notes` | text | yes |  |  |
| `created_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `sent_at` | timestamp with time zone | yes |  |  |
| `sent_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `sent_via` | text | yes |  |  |
| `sent_notes` | text | yes |  |  |
| `received_at` | timestamp with time zone | yes |  |  |
| `approved_at` | timestamp with time zone | yes |  |  |
| `confirmed_at` | timestamp with time zone | yes |  |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, order_number)

#### purchase_order_items

Line items of a purchase order (ordered vs received) †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `purchase_order_id` | uuid | no |  | → `purchase_orders.id` (cascade) |
| `inventory_item_id` | uuid | no |  | → `inventory_items.id` (cascade) |
| `quantity_ordered` | integer | no |  |  |
| `quantity_received` | integer | yes | `0` |  |
| `unit_cost` | numeric(10,2) | no |  |  |
| `total_cost` | numeric(10,2) | yes | `((quantity_ordered)::numeric * unit_cost)` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `is_excluded` | boolean | no | `false` |  |
| `exclusion_reason` | text | yes |  |  |
| `excluded_at` | timestamp with time zone | yes |  |  |
| `excluded_by` | uuid | yes |  | → `auth.users.id` |
| `exclusion_phase` | text | yes |  |  |
| `ordered_pack_qty` | numeric | yes |  |  |
| `pack_size` | numeric | yes |  |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### purchase_order_receipts

Each receiving event against a purchase order line †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `purchase_order_id` | uuid | no |  | → `purchase_orders.id` (cascade) |
| `purchase_order_item_id` | uuid | no |  | → `purchase_order_items.id` (cascade) |
| `quantity_received` | integer | no |  |  |
| `weight` | numeric(10,3) | yes |  |  |
| `weight_unit` | text | yes |  |  |
| `notes` | text | yes |  |  |
| `photo_path` | text | yes |  |  |
| `photo_url` | text | yes |  |  |
| `received_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `received_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### purchase_order_attachments

Files attached to a purchase order †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `purchase_order_id` | uuid | no |  | → `purchase_orders.id` (cascade) |
| `file_name` | text | no |  |  |
| `file_url` | text | no |  |  |
| `storage_path` | text | no |  |  |
| `file_type` | text | yes |  |  |
| `file_size` | integer | yes |  |  |
| `uploaded_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `notes` | text | yes |  |  |
| `uploaded_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### purchase_order_status_history

Every status change of a purchase order †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `purchase_order_id` | uuid | no |  | → `purchase_orders.id` (cascade) |
| `previous_status` | text | yes |  |  |
| `new_status` | text | no |  |  |
| `changed_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `note` | text | yes |  |  |
| `changed_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

### Invoices

#### invoices

Stores uploaded supplier invoices and AI parsing results

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `supplier_id` | uuid | yes |  | → `suppliers.id` (cascade) |
| `invoice_number` | character varying(100) | no |  |  |
| `invoice_date` | date | no |  |  |
| `due_date` | date | yes |  |  |
| `total_amount` | numeric(10,2) | no | `0` |  |
| `file_url` | text | yes |  |  |
| `file_name` | character varying(255) | yes |  |  |
| `file_size` | integer | yes |  |  |
| `file_type` | character varying(50) | yes |  |  |
| `status` | character varying(20) | no | `'uploaded'::character varying` |  |
| `parsed_data` | jsonb | yes |  | Raw JSON data extracted by AI parsing |
| `parsing_confidence` | numeric(3,2) | yes | `0` | Overall confidence in AI parsing accuracy (0-1) |
| `parsing_error` | text | yes |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `created_by` | uuid | yes |  | → `auth.users.id` |
| `processed_at` | timestamp with time zone | yes |  |  |
| `processed_by` | uuid | yes |  | → `auth.users.id` |
| `file_path` | text | yes |  |  |
| `raw_text` | text | yes |  | Original text extracted from the invoice before normalization |
| `clean_text` | text | yes |  | Normalized invoice text after column/spacing cleanup |
| `text_analysis` | jsonb | no | `'{}'::jsonb` | JSON blob describing extraction method, heuristics, and validation stats |
| `confirmed_at` | timestamp with time zone | yes |  |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |
| `pipeline_stage` | text | yes |  | Current stage of the agentic pipeline: extracting \| resolving_supplier \| matching_po \| matching_items \| confirming \| completed \| failed |
| `pipeline_started_at` | timestamp with time zone | yes |  | Timestamp when the orchestrator first started processing this invoice. |
| `pipeline_completed_at` | timestamp with time zone | yes |  | Timestamp when the pipeline reached completed or failed state. |
| `pipeline_error` | text | yes |  | Last error message from the pipeline, if status=error. Sanitized (no stack traces). |
| `vision_confidence` | numeric(4,3) | yes |  | Overall GPT-4o Vision extraction confidence score (0.0–1.0). Null if text extraction was used. |
| `open_exception_count` | integer | no | `0` | Denormalized count of open invoice_exceptions for this invoice. Maintained by triggers. |
| `supplier_fees` | jsonb | no | `'{"other": 0, "delivery": 0, "shipping": 0, "processing": 0}'::jsonb` | Breakdown of supplier fees from this invoice. Keys: delivery, shipping, processing, other. Values are currency amounts. |
| `total_fees` | numeric(10,2) | no | `0` | Sum of all supplier_fees values. Computed on write for fast querying. |
| `fee_source` | text | no | `'none'::text` | How fees were captured: ai_extracted (AI parsed them), manual (admin entered), none (no fees). |
| `fee_cogs_distributed` | boolean | no | `false` | True once fees have been proportionally distributed to inventory_item_cost_history on invoice confirm. |

- **Unique:** (supplier_id, invoice_number)

#### invoice_items

Individual line items parsed from invoices with matching data

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `invoice_id` | uuid | yes |  | → `invoices.id` (cascade) |
| `line_number` | integer | no |  |  |
| `item_description` | text | no |  |  |
| `supplier_item_code` | character varying(100) | yes |  |  |
| `quantity` | numeric(10,3) | no |  |  |
| `unit_price` | numeric(10,4) | no |  |  |
| `total_price` | numeric(10,2) | no |  |  |
| `package_size` | character varying(50) | yes |  |  |
| `unit_type` | character varying(50) | yes |  |  |
| `units_per_package` | integer | yes | `1` | Number of units in package (for case conversion) |
| `matched_item_id` | uuid | yes |  | → `inventory_items.id` |
| `match_confidence` | numeric(3,2) | yes | `0` | Confidence in item matching to inventory (0-1) |
| `match_method` | character varying(50) | yes |  | How this item was matched to an inventory item: exact \| fuzzy \| manual \| sku \| ai \| alias. 'alias' = matched via supplier_item_aliases cache (fastest path). 'manual' = admin-confirmed match via exception queue. |
| `is_reviewed` | boolean | yes | `false` |  |
| `review_notes` | text | yes |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |
| `vision_item_confidence` | numeric(4,3) | yes |  |  |

#### invoice_import_sessions

Tracks user import sessions and review progress

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `invoice_id` | uuid | yes |  | → `invoices.id` (cascade) |
| `user_id` | uuid | yes |  | → `auth.users.id` (cascade) |
| `status` | character varying(20) | no | `'active'::character varying` |  |
| `review_data` | jsonb | no | `'{}'::jsonb` |  |
| `step_progress` | integer | yes | `0` |  |
| `total_steps` | integer | yes | `5` |  |
| `started_at` | timestamp with time zone | yes | `now()` |  |
| `last_activity_at` | timestamp with time zone | yes | `now()` |  |
| `completed_at` | timestamp with time zone | yes |  |  |
| `user_agent` | text | yes |  |  |
| `ip_address` | inet | yes |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### invoice_exceptions

Invoice pipeline exceptions requiring human review. Created by the orchestrator when a stage cannot proceed automatically. Resolved or dismissed via the exception queue UI.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `invoice_id` | uuid | no |  | → `invoices.id` (cascade) |
| `invoice_item_id` | uuid | yes |  | → `invoice_items.id` (cascade) |
| `exception_type` | invoice_exception_type | no |  |  |
| `exception_message` | text | no |  |  |
| `exception_context` | jsonb | no | `'{}'::jsonb` | Structured context for type-specific UI rendering. Schema: see architecture-invoice-cogs.md §1.3.1 |
| `status` | invoice_exception_status | no | `'open'::invoice_exception_status` |  |
| `resolution_notes` | text | yes |  |  |
| `resolved_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `resolved_at` | timestamp with time zone | yes |  |  |
| `pipeline_stage_at_creation` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |
| `severity` | text | no | `'block'::text` | MOK-121: 'block' (default) prevents auto-confirmation; 'info' is informational only and does not block. |

#### invoice_variance_history

MOK-122: permanent record of every variance encountered by the invoice pipeline. Survives exception dismissal. Reads drive supplier-performance reporting.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `invoice_id` | uuid | no |  | → `invoices.id` (cascade) |
| `invoice_item_id` | uuid | yes |  | → `invoice_items.id` (set null) |
| `purchase_order_id` | uuid | yes |  | → `purchase_orders.id` (set null) |
| `supplier_id` | uuid | yes |  | → `suppliers.id` (set null) |
| `variance_type` | text | no |  |  |
| `severity` | text | no | `'info'::text` |  |
| `po_quantity` | numeric | yes |  |  |
| `invoice_quantity` | numeric | yes |  |  |
| `po_unit_cost` | numeric | yes |  |  |
| `invoice_unit_price` | numeric | yes |  |  |
| `po_description` | text | yes |  |  |
| `invoice_description` | text | yes |  |  |
| `variance_pct` | numeric | yes |  |  |
| `threshold_pct` | numeric | yes |  |  |
| `related_exception_id` | uuid | yes |  | → `invoice_exceptions.id` (set null). Set when stage 4 also created an invoice_exceptions row for this variance. NULL for sub-threshold info-only history-only rows that don't need an exception. |
| `acknowledged_at` | timestamp with time zone | yes |  |  |
| `acknowledged_by` | uuid | yes |  |  |
| `acknowledgment_notes` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `now()` |  |

#### order_invoice_matches

Links invoices to purchase orders with confidence scoring

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `purchase_order_id` | uuid | yes |  | → `purchase_orders.id` (cascade) |
| `invoice_id` | uuid | yes |  | → `invoices.id` (cascade) |
| `match_confidence` | numeric(3,2) | no | `0` |  |
| `match_method` | character varying(50) | no | `'manual'::character varying` |  |
| `status` | character varying(20) | no | `'pending'::character varying` |  |
| `quantity_variance` | numeric(10,3) | yes | `0` | Difference between ordered and invoiced quantities |
| `amount_variance` | numeric(10,2) | yes | `0` |  |
| `variance_notes` | text | yes |  |  |
| `reviewed_by` | uuid | yes |  | → `auth.users.id` |
| `reviewed_at` | timestamp with time zone | yes |  |  |
| `review_notes` | text | yes |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (purchase_order_id, invoice_id)

### COGS (cost of goods sold)

#### cogs_periods

Defines reporting periods for COGS computations and period close workflow

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `period_type` | text | no |  |  |
| `start_at` | timestamp with time zone | no |  |  |
| `end_at` | timestamp with time zone | no |  |  |
| `status` | text | no | `'open'::text` |  |
| `closed_at` | timestamp with time zone | yes |  |  |
| `closed_by` | uuid | yes |  | → `profiles.id` (set null) |
| `notes` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique index** `idx_cogs_periods_unique_range`: (tenant_id, start_at, end_at)

#### cogs_reports

Stored periodic COGS results for closed periods (bookkeeping/audit)

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `period_id` | uuid | no |  | → `cogs_periods.id` (cascade) |
| `begin_inventory_value` | numeric(12,2) | no | `0` |  |
| `purchases_value` | numeric(12,2) | no | `0` |  |
| `end_inventory_value` | numeric(12,2) | no | `0` |  |
| `periodic_cogs_value` | numeric(12,2) | no | `0` |  |
| `currency` | text | no | `'USD'::text` |  |
| `inputs` | jsonb | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (period_id)

#### cogs_products

Square ITEM catalog records used for base recipes (theoretical COGS)

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `square_item_id` | text | no |  |  |
| `name` | text | no |  |  |
| `category` | text | yes |  |  |
| `is_active` | boolean | no | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `product_code` | text | yes |  | Stable human-friendly code used to reference products in recipe imports (e.g., LATTE_12OZ) |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, square_item_id)
- **Unique index** `idx_cogs_products_tenant_product_code_unique`: (tenant_id, lower(product_code)) where `product_code IS NOT NULL`

#### cogs_product_recipes

Versioned, effective-dated base recipes at the product level

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `product_id` | uuid | no |  | → `cogs_products.id` (cascade) |
| `version` | integer | no | `1` |  |
| `effective_from` | timestamp with time zone | no |  |  |
| `effective_to` | timestamp with time zone | yes |  |  |
| `yield_qty` | numeric(12,3) | no | `1` |  |
| `yield_unit` | text | no | `'each'::text` |  |
| `notes` | text | yes |  |  |
| `approved_by` | uuid | yes |  | → `profiles.id` (set null) |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### cogs_product_recipe_lines

Ingredient lines for a product recipe †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `recipe_id` | uuid | no |  | → `cogs_product_recipes.id` (cascade) |
| `inventory_item_id` | uuid | no |  | → `inventory_items.id` (restrict) |
| `qty` | numeric(12,4) | no |  |  |
| `unit` | text | no |  |  |
| `loss_pct` | numeric(6,3) | no | `0` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (recipe_id, inventory_item_id)

#### cogs_sellables

Square ITEM_VARIATION catalog records used as sellables in theoretical COGS

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `square_variation_id` | text | no |  |  |
| `product_id` | uuid | no |  | → `cogs_products.id` (cascade) |
| `name` | text | no |  |  |
| `is_active` | boolean | no | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, square_variation_id)

#### cogs_sellable_aliases

Maps old or alternate Square variation IDs to a sellable, with validity dates †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `square_variation_id` | text | no |  |  |
| `sellable_id` | uuid | no |  | → `cogs_sellables.id` (cascade) |
| `valid_from` | timestamp with time zone | yes |  |  |
| `valid_to` | timestamp with time zone | yes |  |  |
| `notes` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, square_variation_id)

#### cogs_sellable_recipe_overrides

Versioned, effective-dated sellable overrides expressed as diff operations

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `sellable_id` | uuid | no |  | → `cogs_sellables.id` (cascade) |
| `version` | integer | no | `1` |  |
| `effective_from` | timestamp with time zone | no |  |  |
| `effective_to` | timestamp with time zone | yes |  |  |
| `notes` | text | yes |  |  |
| `approved_by` | uuid | yes |  | → `profiles.id` (set null) |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### cogs_sellable_recipe_override_ops

Individual add/remove/replace/scale steps of a sellable override †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `override_id` | uuid | no |  | → `cogs_sellable_recipe_overrides.id` (cascade) |
| `op_type` | text | no |  |  |
| `target_inventory_item_id` | uuid | yes |  | → `inventory_items.id` (restrict) |
| `new_inventory_item_id` | uuid | yes |  | → `inventory_items.id` (restrict) |
| `qty` | numeric(12,4) | yes |  |  |
| `unit` | text | yes |  |  |
| `multiplier` | numeric(12,6) | yes |  |  |
| `loss_pct` | numeric(6,3) | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### cogs_modifier_sets

Square modifier lists used to organize modifier options for theoretical COGS add-ons

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `square_modifier_list_id` | text | no |  |  |
| `name` | text | no |  |  |
| `is_active` | boolean | no | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, square_modifier_list_id)

#### cogs_modifier_options

Square modifier options used as add-ons in theoretical COGS

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `modifier_set_id` | uuid | no |  | → `cogs_modifier_sets.id` (cascade) |
| `square_modifier_id` | text | no |  |  |
| `name` | text | no |  |  |
| `is_active` | boolean | no | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, square_modifier_id)

#### cogs_modifier_option_recipes

Versioned, effective-dated recipes attached to a modifier option

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `modifier_option_id` | uuid | no |  | → `cogs_modifier_options.id` (cascade) |
| `version` | integer | no | `1` |  |
| `effective_from` | timestamp with time zone | no |  |  |
| `effective_to` | timestamp with time zone | yes |  |  |
| `notes` | text | yes |  |  |
| `approved_by` | uuid | yes |  | → `profiles.id` (set null) |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

#### cogs_modifier_option_recipe_lines

Ingredient lines for a modifier option recipe

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `recipe_id` | uuid | no |  | → `cogs_modifier_option_recipes.id` (cascade) |
| `inventory_item_id` | uuid | no |  | → `inventory_items.id` (restrict) |
| `qty` | numeric(12,4) | no |  |  |
| `unit` | text | no |  |  |
| `loss_pct` | numeric(6,3) | no | `0` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (recipe_id, inventory_item_id)

#### ai_recipe_estimates

AI-suggested recipe for a product, awaiting or after human review †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `square_product_id` | text | no |  |  |
| `product_name` | text | no |  |  |
| `estimated_ingredients` | jsonb | no | `'[]'::jsonb` |  |
| `ai_model` | text | no | `'gpt-4o'::text` |  |
| `ai_confidence` | numeric(4,3) | yes |  |  |
| `ai_reasoning` | text | yes |  |  |
| `review_status` | text | no | `'pending'::text` |  |
| `reviewed_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `reviewed_at` | timestamp with time zone | yes |  |  |
| `review_notes` | text | yes |  |  |
| `approved_ingredients` | jsonb | yes |  |  |
| `promoted_recipe_id` | uuid | yes |  | → `cogs_product_recipes.id` (set null) |
| `generated_at` | timestamp with time zone | no | `now()` |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |
| `product_id` | uuid | yes |  | → `cogs_products.id` (cascade). The cogs_products row this estimate is for (MOK-180). square_product_id holds its Square item id. |

- **Unique:** (tenant_id, square_product_id)

#### ai_recipe_estimate_batches

A request to estimate recipes for many products at once †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `status` | text | no | `'running'::text` |  |
| `requested_by` | uuid | yes |  | → `auth.users.id` (set null) |
| `total` | integer | no | `0` |  |
| `estimated_cost_usd` | numeric(10,4) | yes |  |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |
| `finished_at` | timestamp with time zone | yes |  |  |

- **Unique index** `ai_recipe_estimate_batches_one_running`: (tenant_id) where `status = 'running'::text`

#### ai_recipe_estimate_batch_items

One product within an AI recipe-estimate batch, with its status †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `batch_id` | uuid | no |  | → `ai_recipe_estimate_batches.id` (cascade) |
| `product_id` | uuid | no |  | → `cogs_products.id` (cascade) |
| `position` | integer | no |  |  |
| `status` | text | no | `'queued'::text` |  |
| `estimate_id` | uuid | yes |  | → `ai_recipe_estimates.id` (set null) |
| `skip_reason` | text | yes |  |  |
| `error` | text | yes |  |  |
| `attempts` | integer | no | `0` |  |
| `started_at` | timestamp with time zone | yes |  |  |
| `finished_at` | timestamp with time zone | yes |  |  |

- **Unique:** (batch_id, product_id)

#### ai_cogs_daily_summaries

Daily COGS figures (periodic and theoretical) computed for AI summaries †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `summary_date` | date | no |  |  |
| `beginning_inventory_value` | numeric(12,2) | no | `0` |  |
| `purchases_value` | numeric(12,2) | no | `0` |  |
| `ending_inventory_value` | numeric(12,2) | no | `0` |  |
| `periodic_cogs` | numeric(12,2) | no | `0` |  |
| `theoretical_cogs` | numeric(12,2) | yes |  |  |
| `recipe_coverage_pct` | numeric(5,2) | yes |  |  |
| `cogs_variance` | numeric(12,2) | yes |  |  |
| `contributing_invoice_ids` | uuid[] | yes | `'{}'::uuid[]` |  |
| `computed_at` | timestamp with time zone | no | `now()` |  |
| `computation_method` | text | no | `'periodic'::text` |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |

- **Unique:** (tenant_id, summary_date)

### Kitchen Display System (KDS)

#### kds_screens

Draft KDS screens (grid size, theme, Square menu) †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  |  |
| `name` | text | no |  |  |
| `grid_rows` | integer | no |  |  |
| `grid_cols` | integer | no |  |  |
| `theme` | text | no | `'warm'::text` |  |
| `square_menu_id` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |
| `draft_updated_at` | timestamp with time zone | no | `now()` |  |

- **Unique:** (tenant_id, name)

#### kds_grid_boxes

Draft layout boxes on a KDS screen grid †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  |  |
| `screen_id` | uuid | no |  | → `kds_screens.id` (cascade) |
| `position` | integer | no |  |  |
| `row_start` | integer | no |  |  |
| `col_start` | integer | no |  |  |
| `row_span` | integer | no |  |  |
| `col_span` | integer | no |  |  |
| `box_type` | text | no |  |  |
| `square_menu_group_id` | text | yes |  |  |
| `aesthetic_image_id` | uuid | yes |  | → `kds_aesthetic_images.id` (set null) |
| `header_override` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |
| `division` | text | no | `'none'::text` |  |
| `box_type_b` | text | yes |  |  |
| `square_menu_group_id_b` | text | yes |  |  |
| `aesthetic_image_id_b` | uuid | yes |  | → `kds_aesthetic_images.id` (set null) |
| `header_override_b` | text | yes |  |  |
| `layout_mode` | text | no | `'simple_list'::text` |  |
| `price_display_mode` | text | no | `'lowest'::text` |  |
| `density` | text | no | `'normal'::text` |  |
| `title_size` | text | no | `'medium'::text` |  |
| `title_align` | text | no | `'left'::text` |  |
| `layout_mode_b` | text | yes |  |  |
| `price_display_mode_b` | text | yes |  |  |
| `density_b` | text | yes |  |  |
| `title_size_b` | text | yes |  |  |
| `title_align_b` | text | yes |  |  |
| `subtitle_override` | text | yes |  |  |
| `subtitle_override_b` | text | yes |  |  |
| `box_border` | text | no | `'none'::text` |  |
| `box_radius` | text | no | `'none'::text` |  |
| `box_background` | text | no | `'none'::text` |  |
| `emphasized_variation_name` | text | yes |  |  |
| `emphasized_variation_explicit_none` | boolean | no | `false` |  |
| `emphasized_variation_name_b` | text | yes |  |  |
| `emphasized_variation_explicit_none_b` | boolean | no | `false` |  |

- **Unique:** (screen_id, position)

#### kds_published_screens

Published copy of KDS screens, shown on the displays †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  |  |
| `name` | text | no |  |  |
| `grid_rows` | integer | no |  |  |
| `grid_cols` | integer | no |  |  |
| `theme` | text | no | `'warm'::text` |  |
| `square_menu_id` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |
| `published_at` | timestamp with time zone | no | `now()` |  |

- **Unique:** (tenant_id, name)

#### kds_published_grid_boxes

Published copy of KDS grid boxes, shown on the displays †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  |  |
| `screen_id` | uuid | no |  | → `kds_published_screens.id` (cascade) |
| `position` | integer | no |  |  |
| `row_start` | integer | no |  |  |
| `col_start` | integer | no |  |  |
| `row_span` | integer | no |  |  |
| `col_span` | integer | no |  |  |
| `box_type` | text | no |  |  |
| `square_menu_group_id` | text | yes |  |  |
| `aesthetic_image_id` | uuid | yes |  | → `kds_aesthetic_images.id` (set null) |
| `header_override` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |
| `division` | text | no | `'none'::text` |  |
| `box_type_b` | text | yes |  |  |
| `square_menu_group_id_b` | text | yes |  |  |
| `aesthetic_image_id_b` | uuid | yes |  | → `kds_aesthetic_images.id` (set null) |
| `header_override_b` | text | yes |  |  |
| `layout_mode` | text | no | `'simple_list'::text` |  |
| `price_display_mode` | text | no | `'lowest'::text` |  |
| `density` | text | no | `'normal'::text` |  |
| `title_size` | text | no | `'medium'::text` |  |
| `title_align` | text | no | `'left'::text` |  |
| `layout_mode_b` | text | yes |  |  |
| `price_display_mode_b` | text | yes |  |  |
| `density_b` | text | yes |  |  |
| `title_size_b` | text | yes |  |  |
| `title_align_b` | text | yes |  |  |
| `subtitle_override` | text | yes |  |  |
| `subtitle_override_b` | text | yes |  |  |
| `box_border` | text | no | `'none'::text` |  |
| `box_radius` | text | no | `'none'::text` |  |
| `box_background` | text | no | `'none'::text` |  |
| `emphasized_variation_name` | text | yes |  |  |
| `emphasized_variation_explicit_none` | boolean | no | `false` |  |
| `emphasized_variation_name_b` | text | yes |  |  |
| `emphasized_variation_explicit_none_b` | boolean | no | `false` |  |

- **Unique:** (screen_id, position)

#### kds_aesthetic_images

Decorative images available to KDS screens †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  |  |
| `name` | text | no |  |  |
| `source_kind` | text | no |  |  |
| `storage_path` | text | yes |  |  |
| `external_url` | text | yes |  |  |
| `alt_text` | text | yes |  |  |
| `mime_type` | text | yes |  |  |
| `width_px` | integer | yes |  |  |
| `height_px` | integer | yes |  |  |
| `bytes` | integer | yes |  |  |
| `is_deleted` | boolean | no | `false` |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |

#### kds_display_overrides

Per-item KDS display changes: alternate name, image, or hidden †

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  |  |
| `target_kind` | text | no |  |  |
| `target_id` | text | no |  |  |
| `alt_display_name` | text | yes |  |  |
| `alt_image_aesthetic_image_id` | uuid | yes |  | → `kds_aesthetic_images.id` (set null) |
| `hidden_from_kds` | boolean | no | `false` |  |
| `created_at` | timestamp with time zone | no | `now()` |  |
| `updated_at` | timestamp with time zone | no | `now()` |  |

- **Unique:** (tenant_id, target_kind, target_id)

#### kds_devices

Registered KDS Raspberry Pi devices with heartbeat monitoring

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `name` | text | no |  |  |
| `setup_code` | text | yes |  | Short registration code (e.g., BIGCAFE-7X4K). Cleared after registration. |
| `setup_code_expires_at` | timestamp with time zone | yes |  |  |
| `auth_token` | text | yes |  | Hashed bearer token for device authentication. Pi stores plaintext. |
| `status` | text | no | `'pending'::text` | Device state: pending (awaiting registration), registered (active), offline (no heartbeat) |
| `screen_1` | text | no | `'drinks'::text` | Screen assignment for HDMI output 1 |
| `screen_2` | text | no | `'food'::text` | Screen assignment for HDMI output 2 |
| `last_heartbeat_at` | timestamp with time zone | yes |  |  |
| `ip_address` | text | yes |  |  |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `registered_at` | timestamp with time zone | yes |  |  |
| `screen_1_id` | uuid | yes |  | → `kds_screens.id` (set null) |
| `screen_2_id` | uuid | yes |  | → `kds_screens.id` (set null) |

- **Unique:** (setup_code)

#### tenant_kds_layouts

Per-tenant KDS screen layout JSON with draft/publish support

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `screen` | text | no |  | KDS screen: drinks or food |
| `layout` | jsonb | no |  | Layout JSON (v1 schema: version, grid, sections, overlays, header, footer) |
| `is_draft` | boolean | no | `false` | true = draft (editor preview), false = published (live KDS) |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `updated_at` | timestamp with time zone | yes | `now()` |  |

- **Unique:** (tenant_id, screen, is_draft)

#### tenant_kds_sheets

Tracks Google Spreadsheet references per tenant for KDS menu configuration

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `tenant_id` | uuid | no |  | → `tenants.id` (cascade) |
| `google_spreadsheet_id` | text | no |  | Google Sheets file ID (from Drive API) |
| `google_sheet_url` | text | no |  | Public edit URL for the spreadsheet |
| `created_at` | timestamp with time zone | yes | `now()` |  |
| `last_synced_at` | timestamp with time zone | yes |  | Last time Square catalog was synced to the sheet |
| `last_imported_at` | timestamp with time zone | yes |  | Last time sheet data was imported into the DB |

- **Unique:** (tenant_id)

#### kds_categories

DEPRECATED — KDS v2 schema (phase 7 cutover, MOK-160). No callers; drop in phase 7.5.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `name` | text | no |  |  |
| `slug` | text | no |  |  |
| `screen` | text | no |  |  |
| `position` | text | yes |  |  |
| `sort_order` | integer | no | `0` |  |
| `color` | text | yes |  |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `icon` | text | yes |  | Icon name for category header (e.g., coffee, tea, croissant) |
| `display_type` | text | yes |  | Display style: featured, price-grid, simple-list, single-price, flavor-options |
| `show_size_header` | boolean | yes | `true` | Whether to show size column headers (Tall/Grande/Venti) |
| `header_text` | text | yes |  | Custom header text for single-price categories |
| `size_labels` | text | yes |  | Pipe-separated size labels (e.g., "Tall\|Grande\|Venti") |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, slug)

#### kds_menu_items

DEPRECATED — KDS v2 schema (phase 7 cutover, MOK-160). No callers; drop in phase 7.5.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `square_item_id` | text | yes |  |  |
| `square_variation_id` | text | yes |  |  |
| `name` | text | no |  |  |
| `display_name` | text | yes |  |  |
| `price_cents` | integer | no |  |  |
| `display_price` | text | yes |  |  |
| `category_id` | uuid | yes |  | → `kds_categories.id` (cascade) |
| `sort_order` | integer | no | `0` |  |
| `is_visible` | boolean | no | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `variation_name` | text | yes |  | Size variation name (e.g., Tall, Grande, Venti, Regular) |
| `display_type` | text | yes |  | Override display type for individual items |
| `featured` | boolean | yes | `false` | Whether this item appears in featured section |
| `bullet_color` | text | yes |  | Bullet color for featured/flavor items: green, yellow, orange, brown, pink, blue, red, teal |
| `parent_item` | text | yes |  | Parent item name for flavor grouping |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique index** `idx_kds_menu_items_tenant_variation_unique`: (tenant_id, square_variation_id) where `square_variation_id IS NOT NULL`

#### kds_images

DEPRECATED — KDS v2 schema (phase 7 cutover, MOK-160). No callers; drop in phase 7.5.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `screen` | text | no |  |  |
| `filename` | text | no |  |  |
| `alt_text` | text | yes |  |  |
| `sort_order` | integer | no | `0` |  |
| `is_active` | boolean | no | `true` |  |
| `created_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, filename)

#### kds_settings

DEPRECATED — KDS v2 schema (phase 7 cutover, MOK-160). No callers; drop in phase 7.5.

| Column | Type | Null | Default | Notes |
|---|---|---|---|---|
| `id` | uuid | no | `gen_random_uuid()` | PK |
| `key` | text | no |  |  |
| `value` | jsonb | no |  |  |
| `updated_at` | timestamp with time zone | no | `timezone('utc'::text, now())` |  |
| `tenant_id` | uuid | no |  | → `tenants.id` (restrict) |

- **Unique:** (tenant_id, key)

## Views

| View | Description |
|---|---|
| `po_supplier_metrics_v` |  |
| `view_pending_manual_inventory_deductions` |  |

## Functions

SD = runs with its owner's rights (`SECURITY DEFINER`).

| Function | Returns | SD | Description |
|---|---|---|---|
| `apply_sale_depletions(p_tenant_id uuid, p_movements jsonb)` | integer |  |  |
| `approve_ai_recipe_estimate(p_tenant_id uuid, p_estimate_id uuid, p_lines jsonb, p_actor_id uuid, p_edited boolean)` | uuid |  |  |
| `bootstrap_platform_admin(admin_email text)` | text | yes | Bootstrap first platform admin |
| `calculate_invoice_total(invoice_uuid uuid)` | numeric |  |  |
| `claim_ai_recipe_batch_item(p_tenant_id uuid, p_batch_id uuid)` | SETOF ai_recipe_estimate_batch_items |  |  |
| `claim_square_webhook_jobs(p_limit integer, p_stale_after interval, p_tenant_id uuid)` | SETOF square_webhook_jobs | yes |  |
| `create_order_notification(p_user_id uuid, p_order_id uuid, p_status character varying, p_order_number character varying)` | uuid | yes |  |
| `db_pre_request()` | void | yes | Hook function called before each database request |
| `decrement_inventory_stock(item_id uuid, quantity integer)` | void |  |  |
| `discard_kds_screen_draft(p_tenant_id uuid, p_screen_id uuid)` | jsonb |  |  |
| `get_admin_user_id()` | uuid | yes | Returns current user ID if admin, otherwise raises exception |
| `get_square_credentials_for_oauth(p_tenant_id uuid)` | TABLE(access_token text, refresh_token text, merchant_id text, environment text) | yes |  |
| `get_tenant_square_credentials(p_tenant_id uuid)` | TABLE(access_token text, application_id text, location_id text, environment text, merchant_id text, webhook_signature_key text) | yes |  |
| `get_tenant_square_credentials_internal(p_tenant_id uuid)` | TABLE(access_token text, application_id text, location_id text, environment text, merchant_id text, webhook_signature_key text) | yes |  |
| `get_unread_notification_count(p_user_id uuid)` | integer | yes |  |
| `handle_new_user()` | trigger | yes |  |
| `handle_updated_at()` | trigger |  |  |
| `increment_inventory_stock(item_id uuid, quantity integer)` | void |  |  |
| `is_admin()` | boolean | yes | Utility function to check if current user has admin privileges |
| `is_tenant_member(p_roles text[])` | boolean | yes |  |
| `kick_square_webhook_worker()` | void | yes |  |
| `log_purchase_order_receipt(p_purchase_order_id uuid, p_purchase_order_item_id uuid, p_quantity integer, p_received_by uuid, p_notes text, p_weight numeric, p_weight_unit text, p_photo_path text, p_photo_url text)` | jsonb |  |  |
| `mark_all_notifications_read(p_user_id uuid)` | integer | yes |  |
| `notify_trial_expiring()` | void |  | Logs tenants with trials expiring within 3 days |
| `publish_kds_screen(p_tenant_id uuid, p_screen_id uuid)` | jsonb |  |  |
| `restore_tenant(tenant_id uuid)` | void | yes | Restore soft-deleted tenant |
| `rpc_po_supplier_metrics(p_start_date timestamp with time zone, p_end_date timestamp with time zone, p_supplier_ids uuid[])` | TABLE(supplier_id uuid, supplier_name text, period_month date, total_pos bigint, total_spend numeric, open_balance numeric, avg_approval_days numeric, avg_issue_days numeric, avg_receipt_days numeric, on_time_ratio numeric, fulfillment_ratio numeric, invoice_exception_rate numeric, variance_rate numeric, avg_invoice_throughput_days numeric, invoice_match_count bigint, invoice_exception_count bigint, variance_match_count bigint) |  |  |
| `set_tenant_context(p_tenant_id uuid)` | void | yes | Sets app.tenant_id session variable for RLS policies |
| `set_tenant_from_request()` | void | yes |  |
| `set_tenant_square_credentials(p_tenant_id uuid, p_access_token text, p_webhook_signature_key text)` | void | yes |  |
| `set_trial_expiration()` | trigger |  |  |
| `shift_inventory_between_items(p_from_item_id uuid, p_to_item_id uuid, p_quantity numeric)` | void |  | Moves quantity between two inventory_items atomically |
| `store_square_credentials(p_tenant_id uuid, p_environment text, p_access_token text, p_refresh_token text, p_merchant_id text, p_expires_at timestamp with time zone)` | void | yes |  |
| `store_square_credentials_internal(p_tenant_id uuid, p_environment text, p_access_token text, p_refresh_token text, p_merchant_id text, p_expires_at timestamp with time zone)` | void | yes |  |
| `sync_invoice_open_exception_count()` | trigger | yes |  |
| `update_inventory_stock(item_id uuid, quantity_change integer, operation_type text, notes text)` | void | yes |  |
| `update_invoice_status()` | trigger |  |  |
| `update_stock_simple(item_id uuid, new_stock integer)` | void | yes |  |
| `update_tenant_kds_layouts_updated_at()` | trigger |  |  |
| `update_tenant_kds_sheets_updated_at()` | trigger |  |  |
| `update_tenant_status_timestamp()` | trigger |  |  |
| `update_tenants_updated_at()` | trigger |  |  |
| `update_updated_at_column()` | trigger |  |  |
| `validate_tenant_status_transition()` | trigger |  |  |
