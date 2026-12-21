/**
 * Shared setup for the sim-recipe dev scripts: env loading, a service client, and a guard that
 * refuses to run against the production Supabase project.
 */
import dotenv from 'dotenv'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'

export const BIGCAFE_TENANT_ID = '4fa1cbbe-49ff-4cde-a686-8d34252945b4'
const PROD_PROJECT_REF = 'tjxarjzohmwqiqdruczv'

export function argValue(args: string[], name: string, fallback: string): string {
  const i = args.indexOf(name)
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback
}

export function devServiceClient(args: string[]): SupabaseClient {
  dotenv.config({ path: argValue(args, '--env', '.env.local') })
  const url = process.env.SUPABASE_URL || process.env.NEXT_PUBLIC_SUPABASE_URL
  const key = process.env.SUPABASE_SECRET_KEY || process.env.SUPABASE_SERVICE_ROLE_KEY
  if (!url || !key) {
    console.error('Missing SUPABASE_URL / NEXT_PUBLIC_SUPABASE_URL or SUPABASE_SECRET_KEY')
    process.exit(1)
  }
  if (url.includes(PROD_PROJECT_REF)) {
    console.error('Refusing to run: this env points at the production database. These scripts are for test data.')
    process.exit(1)
  }
  return createClient(url, key, { auth: { persistSession: false, autoRefreshToken: false } })
}
