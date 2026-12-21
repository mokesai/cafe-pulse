#!/bin/bash
# Simulate a cafe's operations for one tenant on a dev/staging database (MOK-262).
#
#   scripts/full_simulation.sh                         # bigcafe, the 90 days up to yesterday
#   scripts/full_simulation.sh --tenant littlecafe
#   scripts/full_simulation.sh --tenant littlecafe --recipes all
#   scripts/full_simulation.sh --start-date 2026-09-01 --end-date 2026-11-30
#
# Every option is passed to every step. Steps: remove this tenant's earlier simulated activity,
# seed suppliers/inventory/menu, seed recipes for 3 drinks (--recipes all|none|<n>; the rest are
# left for AI Recipes), weekly POs + invoices, daily sales through the real sales-sync code,
# close the whole months, validate. The scripts refuse to run against the production database.
set -euo pipefail
cd "$(dirname "$0")/.."

export SIMULATION_MODE=true
for step in cleanup-simulation seed-drink-ingredients seed-drink-products seed-sim-recipes \
            simulate-operations simulate-sales close-cogs-periods validate-simulation; do
  echo
  echo "▶ $step"
  npx tsx "scripts/$step.ts" "$@"
done
