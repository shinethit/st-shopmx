'use client';

// Supabase clients (phase 2 adapter). TWO clients, separate auth
// storage: the shop OWNER (email/password) and the current STAFF
// member (session minted by the staff-login Edge Function after PIN
// verification). Both talk to the `shopmx` Postgres schema. Config
// comes ONLY from NEXT_PUBLIC_* env vars; a missing variable never
// throws here (callers check isSupabaseConfigured() first).
import { createClient, type SupabaseClient } from '@supabase/supabase-js';

// Schema-typed generics would need generated DB types; the sync
// layer treats rows as plain records, so the client stays untyped.
export type ShopmxClient = SupabaseClient<any, any, any>;

let ownerClient: ShopmxClient | null = null;
let staffClient: ShopmxClient | null = null;

export function isSupabaseConfigured(): boolean {
  return Boolean(
    process.env.NEXT_PUBLIC_SUPABASE_URL &&
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  );
}

function makeClient(storageKey: string, detectSessionInUrl: boolean): ShopmxClient | null {
  if (typeof window === 'undefined' || !isSupabaseConfigured()) return null;
  return createClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL as string,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string,
    {
      db: { schema: 'shopmx' },
      auth: {
        storageKey,
        persistSession: true,
        autoRefreshToken: true,
        detectSessionInUrl,
      },
    }
  ) as ShopmxClient;
}

export function getOwnerClient(): ShopmxClient | null {
  if (!ownerClient) ownerClient = makeClient('st-pos:supabase-owner', true);
  return ownerClient;
}

export function getStaffClient(): ShopmxClient | null {
  if (!staffClient) staffClient = makeClient('st-pos:supabase-staff', false);
  return staffClient;
}

export interface EdgeResult {
  status: number;
  data: any;
}

// Direct fetch (not functions.invoke) so callers see the real HTTP
// status — staff-login distinguishes 401 (bad PIN) from 423 (locked).
// Throws only on network failure; HTTP errors return {status, data}.
export async function invokeEdgeFunction(
  name: string,
  body: Record<string, unknown>,
  accessToken?: string | null
): Promise<EdgeResult> {
  const url = (process.env.NEXT_PUBLIC_SUPABASE_URL as string).replace(/\/+$/, '');
  const anon = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY as string;
  const res = await fetch(url + '/functions/v1/' + name, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      apikey: anon,
      Authorization: 'Bearer ' + (accessToken || anon),
    },
    body: JSON.stringify(body),
  });
  let data: unknown = null;
  try { data = await res.json(); } catch { /* empty body */ }
  return { status: res.status, data };
}
