#!/usr/bin/env node
// Generates doc/DATABASE_SCHEMA.md from the local Supabase database.
//
//   npm run db:schema-doc
//
// Reads the `public` schema (tables, columns, keys, views, functions and their
// COMMENTs) with one read-only query, and rewrites the doc. The output has no
// timestamps, so the same schema always gives the same file; CI can regenerate
// it and fail on a diff. See "Keeping this file current" in the doc.
//
// Connects to the local database only (DATABASE_URL, default below). Apply
// migrations first: `npx supabase@<pinned version> migration up --local`.

import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import pg from 'pg';

const DEFAULT_URL = 'postgresql://postgres:postgres@127.0.0.1:54322/postgres';
const OUTPUT = fileURLToPath(new URL('../doc/DATABASE_SCHEMA.md', import.meta.url));
const LOCKFILE = fileURLToPath(new URL('../package-lock.json', import.meta.url));
const SUPABASE_CLI_VERSION = JSON.parse(readFileSync(LOCKFILE, 'utf8')).packages['node_modules/supabase'].version;

const url = process.env.DATABASE_URL || DEFAULT_URL;
const host = new URL(url).hostname;
if (!['127.0.0.1', 'localhost', '::1', '[::1]'].includes(host)) {
  console.error(`Refusing to read ${host}: this script only reads the local database.`);
  process.exit(1);
}

const QUERY = `
select json_build_object(
 'migration_count', (select count(*) from supabase_migrations.schema_migrations),
 'latest_migration', (select max(version) from supabase_migrations.schema_migrations),
 'tables', (select json_agg(t order by t->>'name') from (
  select json_build_object(
   'name', c.relname,
   'comment', obj_description(c.oid,'pg_class'),
   'rls', c.relrowsecurity,
   'columns', (select json_agg(json_build_object(
       'name', a.attname, 'type', format_type(a.atttypid,a.atttypmod), 'notnull', a.attnotnull,
       'default', pg_get_expr(d.adbin,d.adrelid), 'comment', col_description(c.oid,a.attnum)) order by a.attnum)
     from pg_attribute a left join pg_attrdef d on d.adrelid=a.attrelid and d.adnum=a.attnum
     where a.attrelid=c.oid and a.attnum>0 and not a.attisdropped),
   'pk', (select json_agg(a.attname order by array_position(k.conkey,a.attnum)) from pg_constraint k join pg_attribute a on a.attrelid=k.conrelid and a.attnum=any(k.conkey) where k.conrelid=c.oid and k.contype='p'),
   'fks', (select json_agg(json_build_object(
       'cols', (select json_agg(a.attname order by array_position(k.conkey,a.attnum)) from pg_attribute a where a.attrelid=k.conrelid and a.attnum=any(k.conkey)),
       'ref', (select case when rn.nspname='public' then rc.relname else rn.nspname||'.'||rc.relname end from pg_class rc join pg_namespace rn on rn.oid=rc.relnamespace where rc.oid=k.confrelid),
       'refcols', (select json_agg(a.attname order by array_position(k.confkey,a.attnum)) from pg_attribute a where a.attrelid=k.confrelid and a.attnum=any(k.confkey)),
       'ondelete', k.confdeltype) order by k.conname)
     from pg_constraint k where k.conrelid=c.oid and k.contype='f'),
   'uniques', (select json_agg((select json_agg(a.attname order by array_position(k.conkey,a.attnum)) from pg_attribute a where a.attrelid=k.conrelid and a.attnum=any(k.conkey)) order by k.conname)
     from pg_constraint k where k.conrelid=c.oid and k.contype='u'),
   'unique_indexes', (select json_agg(json_build_object(
       'name', ic.relname,
       'cols', (select json_agg(pg_get_indexdef(i.indexrelid, k, true) order by k) from generate_series(1, i.indnkeyatts) k),
       'where', pg_get_expr(i.indpred, i.indrelid, true)) order by ic.relname)
     from pg_index i join pg_class ic on ic.oid=i.indexrelid
     where i.indrelid=c.oid and i.indisunique and not i.indisprimary
       and not exists (select 1 from pg_constraint k where k.conindid=i.indexrelid))
  ) t
  from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('r','p')) s),
 'views', (select json_agg(json_build_object('name',c.relname,'comment',obj_description(c.oid,'pg_class')) order by c.relname) from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind in ('v','m')),
 'functions', (select json_agg(json_build_object('name',p.proname,'args',pg_get_function_identity_arguments(p.oid),'returns',pg_get_function_result(p.oid),'secdef',p.prosecdef,'comment',obj_description(p.oid,'pg_proc')) order by p.proname, pg_get_function_identity_arguments(p.oid))
   from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f' and not exists (select 1 from pg_depend d where d.objid=p.oid and d.deptype='e'))
)
`;

const client = new pg.Client({ connectionString: url });
try {
  await client.connect();
} catch (err) {
  console.error(`Could not connect to the local database (${err.message}). Is it running? Try: docker/dev.sh status`);
  process.exit(1);
}
let s;
try {
  await client.query('SET default_transaction_read_only = on');
  const { rows } = await client.query(QUERY);
  s = rows[0].json_build_object;
} finally {
  await client.end();
}

// Area for each table, in display order. A table missing here fails the run,
// so a new table cannot be left out of the doc.
const AREAS = [
  ['Tenants and users', ['tenants', 'tenant_memberships', 'tenant_pending_invites', 'platform_admins', 'profiles', 'user_addresses', 'user_favorites', 'credential_audit_log', 'notifications', 'site_settings']],
  ['Customer orders', ['orders', 'order_items']],
  ['Square menu and sales', ['square_menu_items', 'square_menu_item_variations', 'square_menu_categories', 'square_menu_item_categories', 'square_menu_sync_state', 'sales_transactions', 'sales_transaction_items', 'webhook_events', 'square_webhook_jobs']],
  ['Inventory', ['inventory_items', 'inventory_locations', 'inventory_unit_types', 'inventory_settings', 'stock_movements', 'inventory_item_cost_history', 'inventory_valuations', 'inventory_sales_sync_runs', 'low_stock_alerts', 'recipe_ingredients']],
  ['Suppliers and purchase orders', ['suppliers', 'supplier_item_aliases', 'supplier_email_templates', 'supplier_invoice_templates', 'purchase_orders', 'purchase_order_items', 'purchase_order_receipts', 'purchase_order_attachments', 'purchase_order_status_history']],
  ['Invoices', ['invoices', 'invoice_items', 'invoice_import_sessions', 'invoice_exceptions', 'invoice_variance_history', 'order_invoice_matches']],
  ['COGS (cost of goods sold)', ['cogs_periods', 'cogs_reports', 'cogs_products', 'cogs_product_recipes', 'cogs_product_recipe_lines', 'cogs_sellables', 'cogs_sellable_aliases', 'cogs_sellable_recipe_overrides', 'cogs_sellable_recipe_override_ops', 'cogs_modifier_sets', 'cogs_modifier_options', 'cogs_modifier_option_recipes', 'cogs_modifier_option_recipe_lines', 'ai_recipe_estimates', 'ai_recipe_estimate_batches', 'ai_recipe_estimate_batch_items', 'ai_cogs_daily_summaries']],
  ['Kitchen Display System (KDS)', ['kds_screens', 'kds_grid_boxes', 'kds_published_screens', 'kds_published_grid_boxes', 'kds_aesthetic_images', 'kds_display_overrides', 'kds_devices', 'tenant_kds_layouts', 'tenant_kds_sheets', 'kds_categories', 'kds_menu_items', 'kds_images', 'kds_settings']],
];

// Descriptions for tables that have no COMMENT in the database yet. Each one
// should move into a migration (COMMENT ON TABLE ...) and be deleted here.
const FALLBACK = {
  ai_cogs_daily_summaries: 'Daily COGS figures (periodic and theoretical) computed for AI summaries',
  ai_recipe_estimate_batch_items: 'One product within an AI recipe-estimate batch, with its status',
  ai_recipe_estimate_batches: 'A request to estimate recipes for many products at once',
  ai_recipe_estimates: 'AI-suggested recipe for a product, awaiting or after human review',
  cogs_product_recipe_lines: 'Ingredient lines for a product recipe',
  cogs_sellable_aliases: 'Maps old or alternate Square variation IDs to a sellable, with validity dates',
  cogs_sellable_recipe_override_ops: 'Individual add/remove/replace/scale steps of a sellable override',
  credential_audit_log: 'Log of actions on stored credentials (such as Square tokens)',
  inventory_item_cost_history: 'Every change to an inventory item\'s unit cost, and its source',
  inventory_locations: 'Storage locations (walk-in, dry storage, etc.)',
  inventory_settings: 'Per-tenant inventory defaults and alert thresholds',
  inventory_unit_types: 'Units of measure (each, lb, oz, etc.)',
  kds_aesthetic_images: 'Decorative images available to KDS screens',
  kds_display_overrides: 'Per-item KDS display changes: alternate name, image, or hidden',
  kds_grid_boxes: 'Draft layout boxes on a KDS screen grid',
  kds_published_grid_boxes: 'Published copy of KDS grid boxes, shown on the displays',
  kds_published_screens: 'Published copy of KDS screens, shown on the displays',
  kds_screens: 'Draft KDS screens (grid size, theme, Square menu)',
  notifications: 'In-app notifications for a user',
  order_items: 'Line items of a customer order',
  orders: 'Customer orders placed through the site',
  profiles: 'Profile for each signed-in user (name, phone, role); one row per auth user',
  purchase_order_attachments: 'Files attached to a purchase order',
  purchase_order_items: 'Line items of a purchase order (ordered vs received)',
  purchase_order_receipts: 'Each receiving event against a purchase order line',
  purchase_order_status_history: 'Every status change of a purchase order',
  site_settings: 'Customer site switches, such as maintenance mode',
  square_menu_categories: 'Square catalog categories, synced from Square',
  square_menu_item_categories: 'Links Square menu items to their categories',
  square_menu_item_variations: 'Square item variations (sizes, etc.) with prices',
  square_menu_items: 'Square catalog items, synced from Square',
  square_menu_sync_state: 'When the Square menu was last synced, and the result',
  supplier_email_templates: 'Email templates used when sending purchase orders to a supplier',
  tenant_pending_invites: 'Invitations to join a tenant that have not been accepted',
  user_addresses: 'Saved customer addresses',
  user_favorites: 'Customer favorite menu items',
};

const ON_DELETE = { a: '', r: 'restrict', c: 'cascade', n: 'set null', d: 'set default' };
const byName = Object.fromEntries(s.tables.map((t) => [t.name, t]));
const placed = AREAS.flatMap(([, names]) => names);
const missing = s.tables.map((t) => t.name).filter((n) => !placed.includes(n));
const extra = placed.filter((n) => !byName[n]);
if (missing.length || extra.length) {
  console.error(`Tables without an area: ${missing.join(', ') || 'none'}; listed but not in the database: ${extra.join(', ') || 'none'}`);
  process.exit(1);
}

const oneLine = (x) => String(x).replace(/\s+/g, ' ').trim();
const cell = (x) => oneLine(x).replace(/\|/g, '\\|');
const firstSentence = (x) => {
  const t = oneLine(x);
  const m = t.match(/^(.+?[.;])(\s|$)/);
  return m && m[1].length < t.length ? m[1].replace(/[.;]$/, '') : t;
};
const describe = (t) => (t.comment ? firstSentence(t.comment) : FALLBACK[t.name] ? `${FALLBACK[t.name]} †` : '');
const scoped = (t) => (t.columns.some((c) => c.name === 'tenant_id') ? 'yes' : 'no');
const anchor = (n) => `#${n}`;

const out = [];
const p = (...lines) => out.push(...lines);

p('# Database schema',
  '',
  '<!-- GENERATED FILE. Do not edit by hand: run `npm run db:schema-doc`. -->',
  '',
  'Every table, view and function in the `public` schema, generated from a database built from',
  '`supabase/migrations/`. The migrations are the source of truth; this file is a readable snapshot of them.',
  '',
  `- **Migrations applied:** ${s.migration_count} (latest \`${s.latest_migration}\`)`,
  `- **Contents:** ${s.tables.length} tables, ${s.views.length} views, ${s.functions.length} functions`,
  `- **Tenant-scoped:** ${s.tables.filter((t) => scoped(t) === 'yes').length} of ${s.tables.length} tables have a \`tenant_id\` column (the exceptions are \`tenants\` and \`profiles\`)`,
  `- **Row-level security:** enabled on ${s.tables.filter((t) => t.rls).length} of ${s.tables.length} tables`,
  '- Supabase\'s own schemas (`auth`, `storage`, …) are not included.',
  '');

p('## Keeping this file current',
  '',
  'This file is generated. Do not edit it by hand: change the schema with a migration, then regenerate',
  'it. The CI check that fails a pull request with an out-of-date copy is not built yet (step 3), so until',
  'then, keeping it current depends on running the script.',
  '',
  '### 1. The generator script',
  '',
  '`scripts/generate-schema-doc.mjs`, run with `npm run db:schema-doc`. It is plain Node, like the other',
  'scripts, and uses the `pg` package the app already depends on. The script:',
  '',
  '1. Connects to the **local** database only: `postgresql://postgres:postgres@127.0.0.1:54322/postgres`, or',
  '   `DATABASE_URL` when set. It refuses any host other than `127.0.0.1`/`localhost`, so it can never read',
  '   a hosted project.',
  '2. Runs one read-only query against the Postgres catalog (`pg_class`, `pg_attribute`, `pg_constraint`,',
  '   `pg_index`, `pg_proc`) for the `public` schema: tables, columns, types, nullability, defaults,',
  '   primary, foreign and unique keys, unique indexes, row-level security, views, functions, and `COMMENT`s.',
  '3. Writes this file with a fixed layout: tables grouped by area, then sorted by a fixed list, columns in',
  '   table order. It includes no timestamps, so running it twice on the same schema gives an identical',
  '   file, which is what makes the CI check possible.',
  '4. Exits with an error when a table has no area assigned, so a new table cannot be left out silently.',
  '',
  '**Descriptions** come from the database: `COMMENT ON TABLE` and `COMMENT ON COLUMN` in migrations. They',
  'are not stored in the script, so regenerating never loses them. Tables marked † below have no comment',
  'yet; their description is temporary text in the script, and should move into a migration such as:',
  '',
  '```sql',
  'COMMENT ON TABLE public.orders IS \'Customer orders placed through the site\';',
  '```',
  '',
  '### 2. Running it locally',
  '',
  'After adding or pulling a migration:',
  '',
  '```bash',
  `npx --yes supabase@${SUPABASE_CLI_VERSION} migration up --local   # or: docker/dev.sh reset`,
  'npm run db:schema-doc',
  '```',
  '',
  `\`${SUPABASE_CLI_VERSION}\` is the Supabase CLI version pinned in \`package-lock.json\`, the one \`docker/dev.sh\``,
  'uses; it is filled in when the doc is regenerated. Another version may fail on your local database.',
  '',
  'The script needs the project\'s packages on your machine (`npm ci --legacy-peer-deps`). With the Docker',
  'setup they are installed only inside the image, so install them once before the first run.',
  '',
  'Commit `doc/DATABASE_SCHEMA.md` in the same pull request as the migration.',
  '',
  '### 3. The CI check (not built yet)',
  '',
  'To build: add a `schema-doc` job to `.github/workflows/test.yml`. It builds a throwaway database from',
  'the migrations in the pull request, regenerates the file, and fails if it differs from the committed',
  'one. This job is a proposal and has not been run yet:',
  '',
  '```yaml',
  'schema-doc:',
  '  runs-on: ubuntu-latest',
  '  steps:',
  '    - uses: actions/checkout@v4',
  '    - uses: actions/setup-node@v4',
  '      with: { node-version: 22, cache: npm }',
  '    - run: npm ci --legacy-peer-deps',
  '    - name: Start a local database from the migrations',
  '      run: |',
  '        VERSION="$(node -p "require(\'./package-lock.json\').packages[\'node_modules/supabase\'].version")"',
  '        npx --yes "supabase@$VERSION" start --exclude studio,postgres-meta,logflare,vector,imgproxy,edge-runtime,mailpit',
  '    - run: npm run db:schema-doc',
  '    - name: Fail if the committed file is out of date',
  '      run: git diff --exit-code doc/DATABASE_SCHEMA.md || (echo "Run npm run db:schema-doc and commit the result." && exit 1)',
  '```',
  '',
  'It uses the CLI version pinned in `package-lock.json`, as `docker/dev.sh` does, so CI builds the same',
  'Postgres as local development, and it starts the same services. The migrations, not seed data, decide',
  'the schema, so the seed that `start` loads does not affect the result. It never touches the hosted dev',
  'or production projects. To make it blocking, add the job to the required checks for `staging` in',
  'branch protection.',
  '');

p('## Tables by area', '', '† = no description in the database yet (see above).', '');
for (const [area, names] of AREAS) {
  p(`### ${area}`, '', '| Table | Purpose | Tenant-scoped |', '|---|---|---|');
  for (const n of names) p(`| [\`${n}\`](${anchor(n)}) | ${cell(describe(byName[n]))} | ${scoped(byName[n])} |`);
  p('');
}

p('## Table details', '');
for (const [area, names] of AREAS) {
  p(`### ${area}`, '');
  for (const n of names) {
    const t = byName[n];
    p(`#### ${n}`, '');
    if (t.comment) p(`${oneLine(t.comment)}`, '');
    else if (FALLBACK[n]) p(`${FALLBACK[n]} †`, '');
    const fkByCol = {};
    for (const f of t.fks || []) if (f.cols.length === 1) fkByCol[f.cols[0]] = f;
    const pk = t.pk || [];
    p('| Column | Type | Null | Default | Notes |', '|---|---|---|---|---|');
    for (const c of t.columns) {
      const notes = [];
      if (pk.length === 1 && pk[0] === c.name) notes.push('PK');
      const f = fkByCol[c.name];
      if (f) notes.push(`→ \`${f.ref}.${f.refcols[0]}\`${ON_DELETE[f.ondelete] ? ` (${ON_DELETE[f.ondelete]})` : ''}`);
      if (c.comment) notes.push(oneLine(c.comment));
      p(`| \`${c.name}\` | ${cell(c.type)} | ${c.notnull ? 'no' : 'yes'} | ${c.default ? `\`${cell(c.default)}\`` : ''} | ${cell(notes.join('. '))} |`);
    }
    p('');
    const keys = [];
    if (pk.length > 1) keys.push(`- **Primary key:** (${pk.join(', ')})`);
    for (const f of (t.fks || []).filter((f) => f.cols.length > 1))
      keys.push(`- **Foreign key:** (${f.cols.join(', ')}) → \`${f.ref}\` (${f.refcols.join(', ')})${ON_DELETE[f.ondelete] ? `, ${ON_DELETE[f.ondelete]}` : ''}`);
    for (const u of t.uniques || []) keys.push(`- **Unique:** (${u.join(', ')})`);
    for (const ix of t.unique_indexes || [])
      keys.push(`- **Unique index** \`${ix.name}\`: (${ix.cols.join(', ')})${ix.where ? ` where \`${oneLine(ix.where)}\`` : ''}`);
    if (!t.rls) keys.push('- **Row-level security is off.**');
    if (keys.length) p(...keys, '');
  }
}

p('## Views', '', '| View | Description |', '|---|---|');
for (const v of s.views) p(`| \`${v.name}\` | ${cell(v.comment || '')} |`);
p('');

p('## Functions', '', 'SD = runs with its owner\'s rights (`SECURITY DEFINER`).', '', '| Function | Returns | SD | Description |', '|---|---|---|---|');
for (const f of s.functions) p(`| \`${f.name}(${cell(f.args)})\` | ${cell(f.returns)} | ${f.secdef ? 'yes' : ''} | ${cell(f.comment ? firstSentence(f.comment) : '')} |`);
p('');

writeFileSync(OUTPUT, out.join('\n'));
console.log(`Wrote ${OUTPUT} (${s.tables.length} tables, ${s.views.length} views, ${s.functions.length} functions)`);
