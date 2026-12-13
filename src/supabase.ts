import { createClient } from "@supabase/supabase-js";

// Projet Supabase : Project Settings > API (ou « Connect »).
// - SUPABASE_URL : « Project URL », ex. https://abcdefgh.supabase.co
// - SUPABASE_PUBLISHABLE_KEY : clé « publishable » (ou « anon public »). Elle est faite pour être
//   publique : la sécurité vient des règles RLS de supabase/schema.sql, pas du secret de cette clé.
//   Ne mets JAMAIS ici la clé « secret » / « service_role ».
// Les variables VITE_SUPABASE_URL et VITE_SUPABASE_PUBLISHABLE_KEY (fichier .env) priment si définies.
const SUPABASE_URL: string = import.meta.env.VITE_SUPABASE_URL ?? "";
const SUPABASE_PUBLISHABLE_KEY: string = import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY ?? "";

export const supabaseConfigured = Boolean(SUPABASE_URL && SUPABASE_PUBLISHABLE_KEY);

export const supabase = createClient(
  SUPABASE_URL || "https://placeholder.supabase.co",
  SUPABASE_PUBLISHABLE_KEY || "placeholder",
  { auth: { flowType: "pkce", persistSession: true, autoRefreshToken: true, detectSessionInUrl: true } },
);
