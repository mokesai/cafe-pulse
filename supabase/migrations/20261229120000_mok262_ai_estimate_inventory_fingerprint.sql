-- MOK-262: remember which inventory a draft was made from, so the review queue can flag drafts
-- made before inventory changed. NULL (older drafts) counts as out of date.
ALTER TABLE public.ai_recipe_estimates
  ADD COLUMN IF NOT EXISTS inventory_fingerprint text;
