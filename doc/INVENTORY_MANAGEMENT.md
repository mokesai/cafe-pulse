# Inventory Management System - Bulk Upload Guide

This document explains how to use the bulk inventory upload system to efficiently populate your inventory database with items and suppliers.

## Overview

The inventory management system provides two primary bulk upload capabilities:
1. **Suppliers Bulk Upload** - Upload supplier information from YAML files
2. **Inventory Items Bulk Upload** - Upload inventory items with automatic supplier linking

## Prerequisites

- Admin access to the system (role = 'admin' in profiles table)
- Node.js installed for running CLI tools
- Access to production database via service role key

## Suppliers Management

### YAML Format for Suppliers

Create a YAML file following this structure:

```yaml
suppliers:
  - name: "Premium Coffee Roasters"
    contact_person: "Sarah Johnson"
    email: "sarah@premiumcoffee.com"
    phone: "(303) 555-0100"
    address: "1234 Roaster Ave, Denver CO 80202"
    payment_terms: "Net 30"
    notes: "Premium single-origin coffee beans"
    is_active: true
```

### Uploading Suppliers

```bash
# Upload suppliers (merge with existing)
node scripts/bulk-upload-suppliers.js suppliers.yaml

# Replace all existing suppliers
node scripts/bulk-upload-suppliers.js suppliers.yaml --replace

# Specify admin email
node scripts/bulk-upload-suppliers.js suppliers.yaml --admin-email=admin@example.com
```

## Inventory Items Management

### YAML Format for Inventory Items

Create a YAML file with this structure:

```yaml
inventory_items:
  - square_item_id: "COFFEE_BEANS_PIKE_PLACE"
    item_name: "Pike Place Roast Coffee Beans"
    current_stock: 50
    minimum_threshold: 10
    reorder_point: 15
    unit_cost: 8.50
    unit_type: "lb"
    supplier_name: "Premium Coffee Roasters"  # Must match existing supplier
    location: "Coffee Storage"
    notes: "Premium coffee beans for Pike Place Roast"
    is_ingredient: true
```

#### Field Descriptions

**Required Fields:**
- `square_item_id` - Unique identifier matching Square catalog
- `item_name` - Display name for the inventory item
- `unit_type` - Must be one of: 'each', 'lb', 'oz', 'gallon', 'liter', 'ml'

**Optional Fields:**
- `current_stock` - Current quantity in stock (default: 0)
- `minimum_threshold` - Low stock alert threshold (default: 5)
- `reorder_point` - Reorder alert threshold (default: 10)
- `unit_cost` - Cost per unit in USD (default: 0)
- `supplier_name` - Must match existing supplier name exactly
- `location` - Storage location (default: 'main')
- `notes` - Additional notes about the item
- `is_ingredient` - true for raw ingredients, false for finished products (default: true)
- `last_restocked_at` - ISO date string for last restock

#### Validation Rules

1. `square_item_id` must be unique across all inventory items
2. `reorder_point` must be >= `minimum_threshold`
3. All numeric fields must be non-negative
4. `supplier_name` must exactly match an existing supplier in the database
5. `unit_type` must be one of the allowed values

### Uploading Inventory Items

```bash
# Upload inventory items (merge with existing)
node scripts/bulk-upload-inventory.js inventory-items.yaml

# Replace all existing inventory items
node scripts/bulk-upload-inventory.js inventory-items.yaml --replace

# Specify admin email
node scripts/bulk-upload-inventory.js inventory-items.yaml --admin-email=admin@example.com
```

## Example Workflow

1. **Set up suppliers first:**
   ```bash
   node scripts/bulk-upload-suppliers.js suppliers-example.yaml
   ```

2. **Upload inventory items:**
   ```bash
   node scripts/bulk-upload-inventory.js inventory-items-example.yaml
   ```

3. **Verify in admin dashboard:**
   Visit `/admin/inventory` to view uploaded data

## File Examples

### Complete Supplier Example
See `suppliers-example.yaml` for a complete supplier setup with 5 different supplier types.

### Complete Inventory Example  
See `inventory-items-example.yaml` for 25+ inventory items covering:
- Coffee & espresso ingredients
- Syrups & flavorings
- Dairy products
- Food ingredients
- Baked goods (finished products)
- Bottled beverages
- Snacks
- Packaging & supplies

## API Endpoints

### Suppliers API
- **Endpoint:** `POST /api/admin/suppliers/bulk-upload`
- **Body:** `{ adminEmail: string, suppliers: SupplierInput[], replace?: boolean }`

### Inventory API
- **Endpoint:** `POST /api/admin/inventory/bulk-upload`  
- **Body:** `{ adminEmail: string, items: InventoryItemInput[], replace?: boolean }`

## Troubleshooting

### Common Issues

1. **"Access denied: User is not an admin"**
   - Ensure your email has `role = 'admin'` in the profiles table
   - Use the correct admin email with `--admin-email` flag

2. **"Supplier [name] not found in database"**
   - Upload suppliers first before inventory items
   - Ensure supplier names match exactly (case-sensitive)

3. **"square_item_id already exists"**
   - Use `--replace` flag to clear existing items
   - Or ensure your YAML doesn't have duplicate IDs

4. **"Missing required environment variables"**
   - Verify `.env.local` has correct Supabase credentials
   - Ensure `SUPABASE_SECRET_KEY` is set (not just the publishable key)

### Environment Variables Required

```bash
# In .env.local
NEXT_PUBLIC_SUPABASE_URL=https://your-project.supabase.co
SUPABASE_SECRET_KEY=your-service-role-key
ADMIN_EMAIL=your-admin@email.com  # Optional, can use --admin-email flag
```

### Getting Help

1. **View CLI help:**
   ```bash
   node scripts/bulk-upload-suppliers.js --help
   node scripts/bulk-upload-inventory.js --help
   ```

2. **API documentation:**
   ```bash
   curl GET /api/admin/suppliers/bulk-upload
   curl GET /api/admin/inventory/bulk-upload
   ```

## Features

### Automatic Stock Movements
When inventory items are uploaded with `current_stock > 0`, the system automatically creates stock movement records with:
- Movement type: 'purchase'
- Reference ID: 'BULK_UPLOAD'
- Notes: 'Initial inventory bulk upload'

### Data Integrity
- Foreign key constraints ensure supplier references are valid
- Unique constraints prevent duplicate Square IDs
- Check constraints validate numeric ranges and enum values

### Admin Security
- All operations require admin role verification
- Service role key authentication bypasses RLS for bulk operations
- Comprehensive audit trail through stock movements

### Performance
- Batch inserts for efficient database operations
- Indexed fields for fast lookups (square_item_id, supplier_id, stock levels)
- Minimal API calls through direct database access

## Square Catalog Synchronization

### Overview (MOK-255)

Inventory rows are what the café buys and stocks. People create them: in the
Admin UI (often while building purchase orders), from invoices, or by bulk
upload. **Square catalog sync never creates, renames or deletes inventory
rows**, and never sets suppliers or stock. Prepared items the café sells live in
the Square menu mirror (`square_menu_items`), not in inventory.

What sync does is *link* each inventory row to Square with two ids:

| Column | Holds |
|---|---|
| `square_catalog_item_id` | the parent Square ITEM id |
| `square_variation_id` | the Square ITEM_VARIATION id. Square keeps stock counts per variation |

The legacy `square_item_id` column is unchanged. It may hold a variation id, an
item id, or a `manual-<uuid>` placeholder for things that aren't in Square.

The link step (`src/lib/square/inventory-links.ts`) reads `square_item_id` for
unlinked rows, looks those ids up in Square, and fills both columns:

- a variation id → its parent item and the variation itself
- an item id with one variation → the item and that variation
- an item id with several variations → the item only (the stocked variation
  has to be chosen by a person)
- `manual-…` placeholders are skipped; ids Square doesn't know are reported

Pack rows and their single row share both ids (pack-pair invariant).

### When it runs

- On every `catalog.version.updated` webhook (background queue, MOK-106)
- Manual: `POST /api/admin/inventory/sync-square` with `{ dryRun?: boolean }`
- The Square step of `POST /api/admin/inventory/hybrid-sync`

### Stock counts

- **Square → cafe-pulse:** an `inventory.count.updated` event updates the
  single row (`pack_size = 1`) whose `square_variation_id` matches. Pack rows
  are never set from Square. Several single rows for one variation are
  ambiguous, so none is updated.
- **cafe-pulse → Square:** Push to Square sends counts only for single rows
  linked to a variation.

The old CLI scripts `scripts/sync-square-catalog.js` and `scripts/hybrid-sync.js`
were removed in MOK-255: they created rows with guessed suppliers and stock and
weren't tenant-scoped.

## Phase 3: Hybrid Enrichment Process

### Overview
Phase 3 combines Square catalog sync with YAML-based business data enrichment for comprehensive inventory management.

### Hybrid Workflow

**Two-Phase Process:**
1. **Structure Discovery**: Square sync establishes item catalog and basic structure
2. **Business Enrichment**: YAML overlay adds accurate costs, suppliers, locations, thresholds

### Enrichment Tools

**Standalone Enrichment:**
```bash
# Preview enrichment changes
node scripts/enrich-inventory.js inventory-enrichment-example.yaml --dry-run

# Apply enrichment to existing items
node scripts/enrich-inventory.js my-enrichments.yaml
```

**Complete Hybrid Sync:**
```bash
# Full two-phase sync with preview
(removed in MOK-255; use POST /api/admin/inventory/hybrid-sync)

# Full sync with custom enrichment file
(removed in MOK-255; use POST /api/admin/inventory/hybrid-sync)

# Skip Square sync, only enrich
(removed in MOK-255; use POST /api/admin/inventory/hybrid-sync)
```

**Periodic Sync (Scheduled):**
```bash
# Smart periodic sync with freshness checks
node scripts/periodic-sync.js --dry-run

# Weekly full sync
node scripts/periodic-sync.js --mode=hybrid

# Daily enrichment only
node scripts/periodic-sync.js --mode=enrich
```

### Conflict Resolution

**Default Strategy**: YAML data wins for business fields, Square wins for item metadata

**Field Management:**
- **Square-managed**: item_name, description, category_id
- **YAML-managed**: unit_cost, supplier_id, stock levels, thresholds, location, notes

**Smart Features:**
- Data freshness checks (daily enrichment, weekly Square sync)
- Automatic cost estimation for zero-cost items
- Intelligent threshold calculations based on turnover
- Location suggestions based on item types

### Example Enrichment YAML

```yaml
inventory_enrichments:
  - square_item_id: "COFFEE_BEANS_PIKE_PLACE"
    unit_cost: 8.50
    supplier_name: "Premium Coffee Roasters"
    current_stock: 35
    location: "Coffee Storage"
    notes: "Premium single-origin beans, roasted weekly"
    custom_fields:
      expiration_tracking: true
      delivery_schedule: "Tuesdays"
```

### API Endpoints

- **Enrichment**: `POST /api/admin/inventory/enrich`
- **Hybrid Sync**: `POST /api/admin/inventory/hybrid-sync`

## Complete Workflow Guide

### Initial Setup
1. **Upload suppliers**: `node scripts/bulk-upload-suppliers.js suppliers.yaml`
2. **Sync Square catalog**: (removed in MOK-255; use POST /api/admin/inventory/sync-square)
3. **Enrich with business data**: `node scripts/enrich-inventory.js enrichments.yaml`

### Ongoing Management
1. **Daily enrichment**: `node scripts/periodic-sync.js --mode=enrich`
2. **Weekly discovery**: `node scripts/periodic-sync.js --mode=hybrid`
3. **Manual updates**: Use YAML files for bulk business data changes

### Emergency Procedures
1. **Full rebuild**: Use `--replace` flags to completely rebuild inventory
2. **Partial sync**: Use skip flags to run only needed phases
3. **Data validation**: Always use `--dry-run` first for large changes

## Phase 4: Real-Time Webhook Synchronization

### Overview
Phase 4 implements real-time bidirectional sync between Square and your inventory system using webhooks for instant updates.

### Webhook Events Supported

**Catalog Events (`catalog.version.updated`):**
- Triggered when menu items are added, updated, or deleted in Square
- Automatically creates/updates local inventory items
- Preserves local business data (costs, suppliers, thresholds)

**Inventory Events (`inventory.count.updated`):**
- Triggered when stock levels change in Square POS or Dashboard
- Updates local inventory counts in real-time
- Creates automatic stock movements and low stock alerts

### Webhook Setup

**1. Configure Square Webhooks:**
```bash
# Test webhook endpoints accessibility
node scripts/setup-square-webhooks.js --list-existing

# Set up webhook subscriptions (requires public HTTPS URL)
node scripts/setup-square-webhooks.js
```

**2. Required Environment Variables:**
```bash
# Add to .env.local
SQUARE_WEBHOOK_SIGNATURE_KEY=your_webhook_signature_key
NEXT_PUBLIC_SITE_URL=https://your-domain.com
```

**3. Webhook Endpoint (MOK-104):**

Create **one** Square subscription per tenant, with both `catalog.version.updated` and `inventory.count.updated`, pointing at `POST /api/webhooks/square`. Square gives each subscription its own signature key, so one subscription means one key for the tenant.

The older per-event endpoints, `/api/webhooks/square/catalog` and `/api/webhooks/square/inventory`, still work for existing subscriptions but need the same key, so a tenant can't keep two subscriptions.

**4. Background processing (MOK-106):**

The endpoints check the signature, save the event to `square_webhook_jobs` and answer Square within a second. The sync runs afterwards:

- Right after the response, for that tenant's events.
- Every minute while jobs are due, through the `square_webhook_worker` pg_cron job, which calls `POST /api/internal/square-webhooks/process`. This covers retries and jobs whose worker stopped.

Jobs for one tenant run one at a time, oldest first. A failed job is retried after 1, 2, 4, 8 and 16 minutes. After 6 attempts it is marked `dead`, keeping its payload and last error; a tenant without a Square configuration goes straight to `dead`. Each catalog sync also covers catalog events received before it started. Every step is logged as one JSON line with `source: "square-webhook"`.

Setup for each environment:

| Where | Setting |
| -- | -- |
| Web app | `SQUARE_WEBHOOK_WORKER_SECRET`: a long random value |
| Supabase Vault | `square_webhook_worker_secret`: the same value |
| Supabase Vault | `square_webhook_worker_url`: `https://<site>/api/internal/square-webhooks/process` |
| Web app (optional) | `SQUARE_WEBHOOK_BASE_URL`: the base of the URL registered with Square, if it differs from `NEXT_PUBLIC_SITE_URL` |

Every tenant needs a webhook signature key: events without a valid `x-square-hmacsha256-signature` are rejected with 401. For local development only, `SQUARE_WEBHOOK_ALLOW_UNSIGNED=true` accepts events from tenants without a key. `SQUARE_WEBHOOK_MODE=inline` runs the sync before answering, as before MOK-106; use it only as a fallback.

To see what's waiting or failed:

```sql
select tenant_id, event_type, status, attempts, next_attempt_at, last_error
from square_webhook_jobs
where status in ('pending', 'processing', 'dead')
order by received_at desc;
```

### Bidirectional Sync

**Square → Local (Real-time via Webhooks):**
- Menu changes instantly create/update inventory items
- Stock changes from POS instantly update local inventory
- Automatic low stock alerts triggered

**Local → Square (On-demand via API):**
```bash
# Push local inventory counts to Square
curl -X POST /api/admin/inventory/push-to-square \
  -H "Content-Type: application/json" \
  -d '{"adminEmail": "admin@example.com", "pushType": "stock_only"}'
```

### Event-Driven Architecture

**Components:**
- **Webhook Receivers**: Secure endpoints with signature verification
- **Event Processing**: Intelligent conflict resolution and data merging
- **Sync Service**: Centralized business logic for inventory synchronization
- **Audit Trail**: Complete webhook event logging in `webhook_events` table

**Smart Conflict Resolution:**
- Square controls: item names, descriptions, categories
- Local controls: costs, suppliers, stock thresholds, locations
- Automatic: stock levels sync bidirectionally with movement tracking

### Monitoring and Status

**Sync Health Dashboard:**
```bash
# Get sync status and metrics
curl -X POST /api/admin/inventory/sync-status \
  -H "Content-Type: application/json" \
  -d '{"adminEmail": "admin@example.com"}'
```

**Manual Sync Triggers:**
```javascript
import { InventorySyncService } from '@/lib/services/inventory-sync'

// Force manual sync for testing or recovery
const result = await InventorySyncService.forceManualSync('both')
```

### Webhook Event Structure

**Catalog Webhook:**
```json
{
  "type": "catalog.version.updated",
  "event_id": "uuid",
  "data": {
    "object": {
      "catalog_version": {
        "updated_at": "2024-12-18T10:30:00Z"
      }
    }
  }
}
```

**Inventory Webhook:**
```json
{
  "type": "inventory.count.updated", 
  "event_id": "uuid",
  "data": {
    "object": {
      "inventory_counts": [
        {
          "catalog_object_id": "ITEM123",
          "location_id": "LOC456",
          "quantity": "25",
          "state": "IN_STOCK"
        }
      ]
    }
  }
}
```

### Security Features

- **Signature Verification**: Validates webhook authenticity using Square signature
- **Event Deduplication**: Prevents processing the same event multiple times
- **Admin Authentication**: All sync operations require admin access
- **Audit Logging**: Complete trail of all webhook events and sync operations

### Production Deployment

**Requirements:**
1. **Public HTTPS URL**: Webhooks require publicly accessible endpoints
2. **SSL Certificate**: Square requires valid SSL for webhook URLs
3. **Webhook Signature Key**: Configure in Square Developer Console
4. **Database Migration**: Run webhook_events table migration

**Testing:**
```bash
# Test webhook endpoints
curl https://your-domain.com/api/webhooks/square/catalog
curl https://your-domain.com/api/webhooks/square/inventory

# Make test changes in Square Dashboard to trigger webhooks
# Monitor logs for real-time sync processing
```

## Complete Implementation Guide

### Phase-by-Phase Setup

**Phase 1 - Manual Bulk Upload:**
```bash
node scripts/bulk-upload-suppliers.js suppliers.yaml
node scripts/bulk-upload-inventory.js inventory.yaml
```

**Phase 2 - Square Discovery:**
```bash
(removed in MOK-255; use POST /api/admin/inventory/sync-square)
(removed in MOK-255; use POST /api/admin/inventory/sync-square)
```

**Phase 3 - Hybrid Enrichment:**
```bash
(removed in MOK-255; use POST /api/admin/inventory/hybrid-sync)
node scripts/enrich-inventory.js enrichments.yaml
```

**Phase 4 - Real-Time Sync:**
```bash
node scripts/setup-square-webhooks.js
# Configure SQUARE_WEBHOOK_SIGNATURE_KEY
# Deploy to production with public HTTPS
```

### Ongoing Operations

**Daily Management:**
- Real-time updates via webhooks (automatic)
- Manual enrichment: `node scripts/enrich-inventory.js daily-updates.yaml`

**Weekly Management:**  
- Full sync verification: (removed in MOK-255; use POST /api/admin/inventory/hybrid-sync)
- Review sync health: Check `/api/admin/inventory/sync-status`

**Emergency Procedures:**
- Force manual sync: `InventorySyncService.forceManualSync('both')`
- Full rebuild: (removed in MOK-255; use POST /api/admin/inventory/hybrid-sync)
- Webhook reset: `node scripts/setup-square-webhooks.js --delete-all`

## Final Architecture

Your inventory system now provides:
✅ **Manual Control**: YAML-based bulk operations  
✅ **Intelligent Discovery**: Square catalog synchronization  
✅ **Business Enrichment**: Hybrid data management  
✅ **Real-Time Sync**: Webhook-driven live updates  
✅ **Bidirectional Flow**: Push local changes back to Square  
✅ **Complete Audit Trail**: Every change tracked and logged  
✅ **Smart Automation**: Intelligent defaults and conflict resolution