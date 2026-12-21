/**
 * The simulated cafe: suppliers, inventory, menu, recipes. Shared by the seed scripts and the
 * sales simulation so they always agree.
 *
 * Bottles and cans are stocked as "each" with a container size, so a recipe in oz can come off
 * them (MOK-179). Food is stocked as prepackaged items whose variation id is the menu item's,
 * so a sale takes the item straight off stock; drinks need a recipe.
 */
import { simVariationId } from './sim-script-env'

export const SIM_SUPPLIERS = ['Walmart Business', 'Odeko', "Sam's Club", 'Bluepoint Bakery'] as const
export type SimSupplier = (typeof SIM_SUPPLIERS)[number]

export type SimInventoryItem = {
  supplier: SimSupplier
  item_name: string
  square_item_id: string
  unit_type: string
  unit_cost: number
  item_type: 'ingredient' | 'prepackaged'
  content_qty?: number
  content_unit?: 'lb' | 'oz' | 'gallon' | 'liter' | 'ml'
  /** Prepackaged items: the menu item they are sold as. */
  sold_as?: string
}

export const SIM_INVENTORY: SimInventoryItem[] = [
  // Walmart Business
  { supplier: 'Walmart Business', item_name: 'Whole Milk', square_item_id: 'SEED-WM-MILK-WHOLE', unit_type: 'gallon', unit_cost: 4.29, item_type: 'ingredient' },
  { supplier: 'Walmart Business', item_name: '2% Milk', square_item_id: 'SEED-WM-MILK-2PCT', unit_type: 'gallon', unit_cost: 3.99, item_type: 'ingredient' },
  { supplier: 'Walmart Business', item_name: 'Oat Milk', square_item_id: 'SEED-WM-MILK-OAT', unit_type: 'gallon', unit_cost: 7.99, item_type: 'ingredient' },
  { supplier: 'Walmart Business', item_name: 'Almond Milk', square_item_id: 'SEED-WM-MILK-ALMOND', unit_type: 'gallon', unit_cost: 6.49, item_type: 'ingredient' },
  { supplier: 'Walmart Business', item_name: 'Heavy Cream', square_item_id: 'SEED-WM-CREAM-HEAVY', unit_type: 'liter', unit_cost: 4.99, item_type: 'ingredient' },
  { supplier: 'Walmart Business', item_name: 'Whipped Cream Can', square_item_id: 'SEED-WM-WHIP-CAN', unit_type: 'each', unit_cost: 3.49, item_type: 'ingredient', content_qty: 13, content_unit: 'oz' },
  { supplier: 'Walmart Business', item_name: 'Vanilla Syrup', square_item_id: 'SEED-WM-SYRUP-VANILLA', unit_type: 'each', unit_cost: 6.99, item_type: 'ingredient', content_qty: 750, content_unit: 'ml' },
  // Odeko
  { supplier: 'Odeko', item_name: 'Caramel Syrup', square_item_id: 'SEED-ODEKO-SYRUP-CARAMEL', unit_type: 'each', unit_cost: 8.5, item_type: 'ingredient', content_qty: 750, content_unit: 'ml' },
  { supplier: 'Odeko', item_name: 'Hazelnut Syrup', square_item_id: 'SEED-ODEKO-SYRUP-HAZELNUT', unit_type: 'each', unit_cost: 8.5, item_type: 'ingredient', content_qty: 750, content_unit: 'ml' },
  { supplier: 'Odeko', item_name: 'Mocha Sauce', square_item_id: 'SEED-ODEKO-MOCHA', unit_type: 'each', unit_cost: 9.25, item_type: 'ingredient', content_qty: 64, content_unit: 'oz' },
  { supplier: 'Odeko', item_name: 'Strawberry Puree', square_item_id: 'SEED-ODEKO-PUREE-STRAWB', unit_type: 'each', unit_cost: 11, item_type: 'ingredient', content_qty: 1, content_unit: 'liter' },
  { supplier: 'Odeko', item_name: 'Mango Puree', square_item_id: 'SEED-ODEKO-PUREE-MANGO', unit_type: 'each', unit_cost: 11, item_type: 'ingredient', content_qty: 1, content_unit: 'liter' },
  { supplier: 'Odeko', item_name: 'Chai Concentrate', square_item_id: 'SEED-ODEKO-CHAI', unit_type: 'each', unit_cost: 12, item_type: 'ingredient', content_qty: 32, content_unit: 'oz' },
  { supplier: 'Odeko', item_name: 'Matcha Powder', square_item_id: 'SEED-ODEKO-MATCHA', unit_type: 'oz', unit_cost: 1.85, item_type: 'ingredient' },
  { supplier: 'Odeko', item_name: 'Coconut Flakes Topper', square_item_id: 'SEED-ODEKO-COCONUT', unit_type: 'lb', unit_cost: 4.5, item_type: 'ingredient' },
  { supplier: 'Odeko', item_name: 'Caramel Drizzle Topper', square_item_id: 'SEED-ODEKO-DRIZZLE', unit_type: 'each', unit_cost: 7.25, item_type: 'ingredient', content_qty: 500, content_unit: 'ml' },
  // Sam's Club
  { supplier: "Sam's Club", item_name: 'Espresso Beans', square_item_id: 'SEED-SC-ESPRESSO', unit_type: 'lb', unit_cost: 9.5, item_type: 'ingredient' },
  { supplier: "Sam's Club", item_name: 'Cold Brew Concentrate', square_item_id: 'SEED-SC-COLDBREW', unit_type: 'gallon', unit_cost: 18, item_type: 'ingredient' },
  // Bluepoint Bakery: sold as they come
  { supplier: 'Bluepoint Bakery', item_name: 'Croissants', square_item_id: 'SEED-BP-CROISSANT', unit_type: 'each', unit_cost: 1.5, item_type: 'prepackaged', sold_as: 'SIM-FOOD-CROISSANT' },
  { supplier: 'Bluepoint Bakery', item_name: 'Bagels', square_item_id: 'SEED-BP-BAGEL', unit_type: 'each', unit_cost: 1.25, item_type: 'prepackaged', sold_as: 'SIM-FOOD-BAGEL' },
  { supplier: 'Bluepoint Bakery', item_name: 'Danish Pastries', square_item_id: 'SEED-BP-DANISH', unit_type: 'each', unit_cost: 1.6, item_type: 'prepackaged', sold_as: 'SIM-FOOD-DANISH' },
  { supplier: 'Bluepoint Bakery', item_name: 'Sourdough Sandwiches', square_item_id: 'SEED-BP-SOURDOUGH', unit_type: 'each', unit_cost: 3.75, item_type: 'prepackaged', sold_as: 'SIM-FOOD-SOURDOUGH' },
]

/** Square variation id a prepackaged item is sold under (its menu item's single size). */
export function soldAsVariation(item: SimInventoryItem): string | null {
  return item.sold_as ? simVariationId(item.sold_as) : null
}

export type SimProduct = {
  name: string
  catalogId: string
  category: 'Beverages' | 'Food'
  /** Share of sales; all weights sum to 1. */
  weight: number
  priceRange: [number, number]
}

export const SIM_PRODUCTS: SimProduct[] = [
  { name: 'Latte', catalogId: 'SIM-DRINK-LATTE', category: 'Beverages', weight: 0.2, priceRange: [4.75, 5.75] },
  { name: 'Frappuccino', catalogId: 'SIM-DRINK-FRAP', category: 'Beverages', weight: 0.1, priceRange: [5.5, 6.5] },
  { name: 'Double Espresso', catalogId: 'SIM-DRINK-ESPRESSO', category: 'Beverages', weight: 0.08, priceRange: [3.25, 3.75] },
  { name: 'Cold Brew', catalogId: 'SIM-DRINK-COLDBREW', category: 'Beverages', weight: 0.1, priceRange: [4.25, 5.25] },
  { name: 'Refresher', catalogId: 'SIM-DRINK-REFRESHER', category: 'Beverages', weight: 0.08, priceRange: [4.5, 5.5] },
  { name: 'Iced Tea', catalogId: 'SIM-DRINK-ICEDTEA', category: 'Beverages', weight: 0.06, priceRange: [3, 3.75] },
  { name: 'Smoothie', catalogId: 'SIM-DRINK-SMOOTHIE', category: 'Beverages', weight: 0.05, priceRange: [6, 7] },
  { name: 'Matcha Latte', catalogId: 'SIM-DRINK-MATCHA', category: 'Beverages', weight: 0.05, priceRange: [5.25, 6.25] },
  { name: 'Chai Latte', catalogId: 'SIM-DRINK-CHAI', category: 'Beverages', weight: 0.06, priceRange: [5, 6] },
  { name: 'Caramel Latte', catalogId: 'SIM-DRINK-CARAMEL', category: 'Beverages', weight: 0.04, priceRange: [5.75, 6.75] },
  { name: 'Hazelnut Latte', catalogId: 'SIM-DRINK-HAZELNUT', category: 'Beverages', weight: 0.02, priceRange: [5.75, 6.75] },
  { name: 'Croissant', catalogId: 'SIM-FOOD-CROISSANT', category: 'Food', weight: 0.06, priceRange: [3.5, 4.5] },
  { name: 'Bagel', catalogId: 'SIM-FOOD-BAGEL', category: 'Food', weight: 0.04, priceRange: [2.5, 3.5] },
  { name: 'Danish Pastry', catalogId: 'SIM-FOOD-DANISH', category: 'Food', weight: 0.03, priceRange: [3, 4] },
  { name: 'Sourdough Sandwich', catalogId: 'SIM-FOOD-SOURDOUGH', category: 'Food', weight: 0.03, priceRange: [8, 10] },
]

export type SimRecipeLine = { item: string; qty: number; unit: string }

/** Drink recipes by product name (inventory item names). Food has none: it is sold as stocked. */
export const SIM_RECIPES: Record<string, SimRecipeLine[]> = {
  'Latte': [{ item: 'Whole Milk', qty: 10, unit: 'oz' }, { item: 'Espresso Beans', qty: 18, unit: 'g' }],
  'Double Espresso': [{ item: 'Espresso Beans', qty: 18, unit: 'g' }],
  'Iced Tea': [{ item: 'Vanilla Syrup', qty: 1, unit: 'oz' }],
  'Frappuccino': [
    { item: 'Whole Milk', qty: 8, unit: 'oz' },
    { item: 'Mocha Sauce', qty: 1.5, unit: 'oz' },
    { item: 'Whipped Cream Can', qty: 0.5, unit: 'oz' },
  ],
  'Cold Brew': [{ item: 'Cold Brew Concentrate', qty: 4, unit: 'oz' }, { item: 'Whole Milk', qty: 2, unit: 'oz' }],
  'Refresher': [{ item: 'Strawberry Puree', qty: 2, unit: 'oz' }, { item: 'Mango Puree', qty: 1, unit: 'oz' }],
  'Smoothie': [{ item: 'Whole Milk', qty: 8, unit: 'oz' }, { item: 'Strawberry Puree', qty: 2.5, unit: 'oz' }],
  'Matcha Latte': [{ item: 'Oat Milk', qty: 10, unit: 'oz' }, { item: 'Matcha Powder', qty: 0.15, unit: 'oz' }],
  'Chai Latte': [{ item: 'Oat Milk', qty: 8, unit: 'oz' }, { item: 'Chai Concentrate', qty: 4, unit: 'oz' }],
  'Caramel Latte': [
    { item: 'Espresso Beans', qty: 18, unit: 'g' },
    { item: 'Caramel Syrup', qty: 1, unit: 'oz' },
    { item: 'Whole Milk', qty: 10, unit: 'oz' },
  ],
  'Hazelnut Latte': [
    { item: 'Espresso Beans', qty: 18, unit: 'g' },
    { item: 'Hazelnut Syrup', qty: 1, unit: 'oz' },
    { item: 'Whole Milk', qty: 10, unit: 'oz' },
  ],
}

/** Recipes seeded by default (--recipes 3): the rest are left for AI Recipes to estimate. */
export const DEFAULT_RECIPE_PRODUCTS = ['Latte', 'Double Espresso', 'Iced Tea']
