/**
 * AI Recipe Service
 *
 * Uses OpenRouter (openai/gpt-4o) to generate AI-estimated ingredient recipes
 * for Square catalog products based on product metadata and known inventory items.
 *
 * IMPORTANT: This service returns estimates only. It does NOT write to
 * cogs_product_recipes. Estimates require human approval via the approve endpoint
 * before being promoted to cogs_product_recipes.
 *
 * FR-16, FR-17 — P2 COGS
 */

// ============================================================
// Types
// ============================================================

import { parseVariationPlan, type VariationPlan } from '@/lib/cogs/variation-changes'

export interface SquareProductInput {
  id: string           // Square product / cogs_products.id
  square_item_id: string
  name: string
  description?: string | null
  category?: string | null
  price_cents?: number | null  // price in cents for context
  /** The product's variations (sizes, packs, flavours) as cogs_sellables (MOK-261). */
  variations?: Array<{ id: string; name: string }>
}

export interface InventoryItemCandidate {
  id: string           // inventory_items.id (UUID)
  item_name: string
  unit_type: string    // 'each' | 'lb' | 'oz' | 'gallon' | 'liter' | 'ml'
  unit_cost: number
  is_ingredient: boolean
  /** ingredient | supply | prepackaged (MOK-262: picks what each prompt sees). */
  item_type?: string | null
  category?: string | null
  /** What one stock unit holds, e.g. 750 ml per bottle (MOK-180). */
  content_qty?: number | null
  content_unit?: string | null
}

export interface AiRecipeEstimate {
  inventory_item_id: string
  item_name: string
  quantity: number
  unit: string
  confidence: number           // 0.0–1.0 per ingredient
  is_ai_estimated: true        // always true; required by FR-17
  notes?: string
}

export interface AiRecipeEstimateResult {
  product_id: string
  product_name: string
  estimates: AiRecipeEstimate[]
  overall_confidence: number   // 0.0–1.0
  ai_reasoning?: string
  ai_model: string
  is_ai_estimated: true
  /** Changes for each variation other than the base (MOK-261); absent for single-variation products. */
  variation_plan?: VariationPlan
  /** Parts of the model's variation output that were left out, and why. */
  variation_notes?: string[]
}

// ============================================================
// OpenRouter client (Node.js/Next.js — NOT for Deno Edge Function)
// ============================================================

const OPENROUTER_BASE_URL = 'https://openrouter.ai/api/v1'
const OPENROUTER_MODEL = 'openai/gpt-4o'

interface OpenRouterMessage {
  role: 'system' | 'user' | 'assistant'
  content: string
}

interface OpenRouterResponse {
  choices: Array<{
    message: {
      content: string
    }
  }>
  usage?: {
    prompt_tokens: number
    completion_tokens: number
    total_tokens: number
  }
}

async function callOpenRouter(messages: OpenRouterMessage[]): Promise<OpenRouterResponse> {
  const apiKey = process.env.OPENROUTER_API_KEY
  if (!apiKey) {
    throw new Error('OPENROUTER_API_KEY environment variable is not set')
  }

  const response = await fetch(`${OPENROUTER_BASE_URL}/chat/completions`, {
    method: 'POST',
    headers: {
      'Authorization': `Bearer ${apiKey}`,
      'Content-Type': 'application/json',
      'HTTP-Referer': 'https://cafe-pulse.mokesai.com',
      'X-Title': 'Cafe Pulse COGS AI Recipe Estimator',
    },
    body: JSON.stringify({
      model: OPENROUTER_MODEL,
      messages,
      response_format: { type: 'json_object' },
      temperature: 0.2,  // Low temperature for consistent structured output
    }),
  })

  if (!response.ok) {
    const errorText = await response.text().catch(() => 'unknown error')
    throw new Error(`OpenRouter API error ${response.status}: ${errorText}`)
  }

  return response.json() as Promise<OpenRouterResponse>
}

// ============================================================
// Recipe generation prompt
// ============================================================

function buildSystemPrompt(): string {
  return `You are an expert culinary cost analyst for cafe and restaurant operations.
Your task is to estimate the ingredients and quantities needed to produce menu items.
You will be given a menu item (name, description, category, price) and a list of available inventory items.
Return ONLY valid JSON matching the exact schema below. No markdown, no explanation.

OUTPUT SCHEMA:
{
  "estimates": [
    {
      "inventory_item_id": "<UUID from the provided inventory list>",
      "item_name": "<exact item_name from the provided inventory list>",
      "quantity": <number — how much of this ingredient per serving>,
      "unit": "<one of: each, g, oz, lb, ml, liter, gallon>",
      "confidence": <0.0–1.0 — how confident you are this ingredient is used>,
      "notes": "<optional brief note about why this ingredient was chosen>"
    }
  ],
  "overall_confidence": <0.0–1.0>,
  "reasoning": "<brief explanation of your ingredient choices>",
  "base_variation_id": "<id of the variation the estimates above describe, when VARIATIONS are listed>",
  "variations": [
    {
      "variation_id": "<id from VARIATIONS, not the base>",
      "changes": [
        { "op": "replace", "target_inventory_item_id": "<base item>", "new_inventory_item_id": "<candidate>", "quantity": <optional>, "unit": "<optional>" },
        { "op": "multiplier", "target_inventory_item_id": "<base item, or null for the whole recipe>", "multiplier": <number> },
        { "op": "add", "new_inventory_item_id": "<candidate>", "quantity": <number>, "unit": "<unit>" },
        { "op": "remove", "target_inventory_item_id": "<base item>" }
      ]
    }
  ]
}

RULES:
- Only use inventory_item_id values from the provided candidate list.
- If an item clearly has no matching ingredients in the list, return an empty estimates array.
- Focus on ingredients with is_ingredient=true first.
- Packaging (MOK-262): items with type "supply" are cups, lids, straws, sleeves, clamshells, bags, wraps and similar.
  Add the packaging the item is served in, choosing only from the supplies listed, by matching their names:
  - Drinks: one cup and one matching lid, plus one straw if the drink is iced or blended.
    When the item has sizes and none is given, use the regular (middle) size cup and its lid.
  - Food served to the customer: one serving container that fits the item, matched by the container's name, shape or stated use
    (e.g. a rectangular clamshell for a panini, a square clamshell for tequenos), plus a bag, wrap or sleeve if one is clearly meant for it.
  - Retail or prepackaged items sold in their own package: no packaging.
  Use quantity 1 and unit "each" for each packaging item. If no listed supply clearly fits, leave packaging out rather than guess.
- Units must be one of: each, g, oz, lb, ml, liter, gallon. No other units (no "shot", "pump", "tbsp").
- "oz" means FLUID ounces for liquids (milk, syrup) and WEIGHT ounces for solids.
- The unit must convert to the item's stock unit: weights (g, oz, lb) with weights, volumes (ml, liter, gallon, oz) with volumes.
  An item counted in "each" with a size (e.g. "each, 750 ml per unit") also takes volume or weight in that size's kind.
  An item counted in "each" with no size takes only "each".
- Convert pumps and shots yourself: 1 syrup pump ~0.25 oz, 1 espresso shot ~9 g of beans.
- Use realistic cafe/coffee shop quantities (e.g., espresso ~18 g, milk for a 12 oz latte ~8 oz).
- overall_confidence reflects how well the product name/description maps to clear ingredients.
- Do NOT invent inventory_item_ids — they must match exactly from the provided candidates.
- Variations (MOK-261): when VARIATIONS are listed, the estimates describe ONE base variation: the regular (middle) size,
  the single item of a multi-pack, or the plainest flavour. Set base_variation_id to it.
  For every other variation, list only what differs from the base:
  - sizes: replace the cup and lid with that size's, and scale milk, syrup and other liquids with "multiplier" on that item
    (e.g. 12 oz → 16 oz is about 1.33); "add" an extra espresso shot as beans (about 9 g) rather than scaling espresso;
  - multi-packs ("3 for", "6 pack", "dozen"): one "multiplier" with target null and the pack count;
  - flavours: "replace" the base flavouring or filling with the variation's.
  Give an entry for EVERY variation other than the base, including smaller sizes (e.g. Tall: smaller cup and lid,
  milk × about 0.75). Use an empty "changes" list only when that variation really is the same as the base.
  When no VARIATIONS are listed, leave "variations" empty.`
}

function buildUserPrompt(
  product: SquareProductInput,
  candidates: InventoryItemCandidate[]
): string {
  const priceStr = product.price_cents != null
    ? `$${(product.price_cents / 100).toFixed(2)}`
    : 'unknown'

  const candidateList = candidates
    .map(c => `  - id: "${c.id}" | name: "${c.item_name}" | unit: ${c.unit_type}${c.content_qty && c.content_unit ? ` (${c.content_qty} ${c.content_unit} per unit)` : ''} | cost: $${c.unit_cost.toFixed(4)} | is_ingredient: ${c.is_ingredient}${c.item_type ? ` | type: ${c.item_type}` : ''}${c.category ? ` | category: ${c.category}` : ''}`)
    .join('\n')

  const variationList = (product.variations ?? []).length > 1
    ? `\nVARIATIONS:\n${product.variations!.map(v => `  - id: "${v.id}" | name: "${v.name}"`).join('\n')}\n`
    : ''

  return `MENU ITEM:
Name: ${product.name}
Description: ${product.description || 'none'}
Category: ${product.category || 'unknown'}
Price: ${priceStr}

${variationList}
AVAILABLE INVENTORY CANDIDATES:
${candidateList || '  (no candidates provided)'}

Estimate the recipe ingredients for ONE SERVING of this menu item using only the inventory candidates listed above.`
}

// ============================================================
// Parsing / validation
// ============================================================

interface RawEstimate {
  inventory_item_id?: unknown
  item_name?: unknown
  quantity?: unknown
  unit?: unknown
  confidence?: unknown
  notes?: unknown
}

interface RawAiResponse {
  estimates?: RawEstimate[]
  overall_confidence?: unknown
  reasoning?: unknown
  base_variation_id?: unknown
  variations?: unknown
}

/** The variation part of a result, for products with more than one variation (MOK-261). */
function variationPart(raw: unknown, product: SquareProductInput, candidates: InventoryItemCandidate[], baseItemIds: string[]) {
  if ((product.variations ?? []).length < 2) return {}
  const { plan, dropped } = parseVariationPlan(raw, {
    sellables: product.variations!,
    allowedItemIds: new Set(candidates.map(c => c.id)),
    baseItemIds: new Set(baseItemIds),
  })
  return { variation_plan: plan, variation_notes: dropped }
}

function parseAndValidateEstimates(
  raw: RawAiResponse,
  candidates: InventoryItemCandidate[]
): AiRecipeEstimate[] {
  if (!Array.isArray(raw.estimates)) return []

  const candidateMap = new Map(candidates.map(c => [c.id, c]))
  const results: AiRecipeEstimate[] = []

  for (const e of raw.estimates) {
    if (e == null || typeof e !== 'object') continue

    const rawEstimate = e as RawEstimate
    const itemId = typeof rawEstimate.inventory_item_id === 'string'
      ? rawEstimate.inventory_item_id.trim()
      : null
    if (!itemId || !candidateMap.has(itemId)) continue  // reject hallucinated IDs

    const candidate = candidateMap.get(itemId)!
    const quantity = typeof rawEstimate.quantity === 'number' && rawEstimate.quantity > 0
      ? rawEstimate.quantity
      : null
    if (!quantity) continue

    const confidence = typeof rawEstimate.confidence === 'number'
      ? Math.max(0, Math.min(1, rawEstimate.confidence))
      : 0.5

    const notes = typeof rawEstimate.notes === 'string' && rawEstimate.notes.trim()
      ? rawEstimate.notes.trim()
      : undefined

    results.push({
      inventory_item_id: itemId,
      item_name: candidate.item_name,
      quantity,
      // Keep the model's unit even if unsupported; review flags it and approve refuses it.
      unit: typeof rawEstimate.unit === 'string' && rawEstimate.unit.trim()
        ? rawEstimate.unit.trim().toLowerCase()
        : candidate.unit_type,
      confidence,
      is_ai_estimated: true,
      notes,
    })
  }

  return results
}

// ============================================================
// Main export — generateRecipeEstimates
// ============================================================

/**
 * Generate AI recipe estimates for a batch of products.
 *
 * @param products - Square products to estimate recipes for
 * @param candidates - Available inventory items (ingredient candidates)
 * @returns Array of recipe estimate results (one per product)
 *
 * NOTE: Does NOT write to any database. Returns estimates only.
 *       Human must approve via POST /api/admin/cogs/recipes/[id]/approve.
 */
export async function generateRecipeEstimates(
  products: SquareProductInput[],
  candidates: InventoryItemCandidate[]
): Promise<AiRecipeEstimateResult[]> {
  const results: AiRecipeEstimateResult[] = []

  // Process products sequentially to avoid rate limit bursts
  for (const product of products) {
    const result = await generateSingleRecipeEstimate(product, candidates)
    results.push(result)
  }

  return results
}

/**
 * CI_MOCK_AI_PARSING=true (E2E in CI): a fixed estimate without calling the AI, so browser tests
 * can generate and approve estimates at no cost. One unit of each of the first two ingredients
 * stocked in a recipe unit, so the estimate passes approval checks.
 */
const MOCK_UNITS = new Set(['each', 'g', 'oz', 'lb', 'ml', 'liter', 'gallon'])

export function mockRecipeEstimate(product: SquareProductInput, candidates: InventoryItemCandidate[]): AiRecipeEstimateResult {
  const picks = candidates.filter(c => MOCK_UNITS.has((c.unit_type || '').toLowerCase())).slice(0, 2)
  return {
    product_id: product.id,
    product_name: product.name,
    estimates: picks.map(c => ({
      inventory_item_id: c.id,
      item_name: c.item_name,
      quantity: 1,
      unit: c.unit_type.toLowerCase(),
      confidence: 0.5,
      is_ai_estimated: true as const,
      notes: 'CI mock estimate',
    })),
    overall_confidence: picks.length > 0 ? 0.5 : 0,
    ai_reasoning: 'CI mock estimate (CI_MOCK_AI_PARSING=true); no AI was called.',
    ai_model: 'ci-mock',
    is_ai_estimated: true,
    // Variations: the first is the base; the last doubles the whole recipe.
    ...variationPart(
      (product.variations ?? []).length > 1
        ? {
            base_variation_id: product.variations![0].id,
            variations: [{ variation_id: product.variations![product.variations!.length - 1].id, changes: [{ op: 'multiplier', target_inventory_item_id: null, multiplier: 2 }] }],
          }
        : {},
      product,
      candidates,
      picks.map(c => c.id),
    ),
  }
}

/**
 * Generate AI recipe estimate for a single product.
 */
export async function generateSingleRecipeEstimate(
  product: SquareProductInput,
  candidates: InventoryItemCandidate[]
): Promise<AiRecipeEstimateResult> {
  if (process.env.CI_MOCK_AI_PARSING === 'true') return mockRecipeEstimate(product, candidates)

  const messages: OpenRouterMessage[] = [
    { role: 'system', content: buildSystemPrompt() },
    { role: 'user', content: buildUserPrompt(product, candidates) },
  ]

  let raw: RawAiResponse = {}
  let aiReasoning: string | undefined

  try {
    const response = await callOpenRouter(messages)
    const content = response.choices?.[0]?.message?.content ?? '{}'

    try {
      raw = JSON.parse(content) as RawAiResponse
    } catch {
      console.warn('[ai-recipe-service] Failed to parse JSON response for product', product.id, content.slice(0, 200))
      raw = {}
    }

    if (response.usage) {
      console.log(JSON.stringify({
        event: 'ai_recipe_token_usage',
        product_id: product.id,
        product_name: product.name,
        model: OPENROUTER_MODEL,
        prompt_tokens: response.usage.prompt_tokens,
        completion_tokens: response.usage.completion_tokens,
        total_tokens: response.usage.total_tokens,
        timestamp: new Date().toISOString(),
      }))
    }

    aiReasoning = typeof raw.reasoning === 'string' ? raw.reasoning.trim() : undefined
  } catch (err) {
    console.error('[ai-recipe-service] OpenRouter call failed for product', product.id, err)
    // Return empty result on error rather than throwing — let caller handle
    return {
      product_id: product.id,
      product_name: product.name,
      estimates: [],
      overall_confidence: 0,
      ai_reasoning: `Error generating estimate: ${err instanceof Error ? err.message : String(err)}`,
      ai_model: OPENROUTER_MODEL,
      is_ai_estimated: true,
    }
  }

  const estimates = parseAndValidateEstimates(raw, candidates)
  const overallConfidence = typeof raw.overall_confidence === 'number'
    ? Math.max(0, Math.min(1, raw.overall_confidence))
    : estimates.length > 0
      ? estimates.reduce((sum, e) => sum + e.confidence, 0) / estimates.length
      : 0

  return {
    product_id: product.id,
    product_name: product.name,
    estimates,
    overall_confidence: overallConfidence,
    ai_reasoning: aiReasoning,
    ai_model: OPENROUTER_MODEL,
    is_ai_estimated: true,
    ...variationPart(raw, product, candidates, estimates.map(e => e.inventory_item_id)),
  }
}
