import {createClient, type SupabaseClient} from '@supabase/supabase-js';
import {hasValidSupabaseConfig} from '../utils/examLogic';

const envUrl = (import.meta.env?.VITE_SUPABASE_URL as string | undefined)?.trim() || '';
const envKey =
  (import.meta.env?.VITE_SUPABASE_ANON_KEY as string | undefined)?.trim() ||
  (import.meta.env?.VITE_SUPABASE_PUBLISHABLE_KEY as string | undefined)?.trim() ||
  '';

const supabaseUrl = envUrl;
const supabasePublicKey = envKey;

export const isSupabaseConfigured = hasValidSupabaseConfig(supabaseUrl, supabasePublicKey);

export const supabaseProjectHost = (() => {
  if (!supabaseUrl) return '';
  try {
    return new URL(supabaseUrl).host;
  } catch {
    return '';
  }
})();

let cachedClient: SupabaseClient | null = null;

export function getSupabaseClient(): SupabaseClient | null {
  if (!isSupabaseConfigured) return null;
  if (!cachedClient) {
    cachedClient = createClient(supabaseUrl, supabasePublicKey, {
      auth: {
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl: true,
      },
    });
  }
  return cachedClient;
}
