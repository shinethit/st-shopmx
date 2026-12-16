// Shared helpers for shopmx Edge Functions (staff-login, staff-admin).
// No external deps: fetch to PostgREST / GoTrue directly.
// Runtime: self-hosted edge-runtime, VERIFY_JWT=false — each function
// does its own auth. Never log PINs or tokens.

export const ROLES = ["admin", "manager", "cashier"] as const;
export const PERMISSIONS = [
  "pos",
  "view_reports",
  "edit_inventory",
  "manage_users",
  "view_costs",
  "apply_discount",
  "delete_sales",
  "manage_credits",
  "manage_expenses",
] as const;

export type StaffProfile = {
  id: string;
  shop_id: string;
  auth_user_id: string | null;
  username: string;
  role: string;
  permissions: string[];
  active: boolean;
};

const deno = (globalThis as unknown as { Deno: any }).Deno;

export function serve(handler: (req: Request) => Promise<Response>): void {
  deno.serve(handler);
}

function env(name: string): string {
  const v = deno.env.get(name);
  if (!v) throw new Error(`missing env ${name}`);
  return v;
}

// SUPABASE_URL is the internal gateway (http://api-gw:8000); Kong routes
// /rest/v1/* to PostgREST and /auth/v1/* to GoTrue.
const base = () => env("SUPABASE_URL").replace(/\/$/, "");
const anonKey = () => env("SUPABASE_ANON_KEY");
const serviceKey = () => env("SUPABASE_SERVICE_ROLE_KEY");

export const CORS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers":
    "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

export function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { ...CORS, "Content-Type": "application/json" },
  });
}

export const err = (status: number, error: string, extra?: object) =>
  json(status, { error, ...extra });

/** Returns a Response to short-circuit with, or null to continue. */
export function preflight(req: Request): Response | null {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return err(405, "method_not_allowed");
  return null;
}

export async function readBody(
  req: Request,
): Promise<Record<string, unknown> | null> {
  try {
    const b = await req.json();
    return b && typeof b === "object" && !Array.isArray(b) ? b : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ validation
const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const isUuid = (v: unknown): v is string =>
  typeof v === "string" && UUID_RE.test(v);
export const isPin = (v: unknown): v is string =>
  typeof v === "string" && /^[0-9]{8}$/.test(v);
export const isUsername = (v: unknown): v is string =>
  typeof v === "string" &&
  v.trim().length >= 1 &&
  v.trim().length <= 64 &&
  // no control chars; Myanmar usernames allowed
  !/[\u0000-\u001f\u007f]/.test(v);
export const isRole = (v: unknown): v is string =>
  typeof v === "string" && (ROLES as readonly string[]).includes(v);
export const isPermissions = (v: unknown): v is string[] =>
  Array.isArray(v) &&
  v.every((p) =>
    typeof p === "string" && (PERMISSIONS as readonly string[]).includes(p)
  );

// ------------------------------------------------------- PostgREST (svc)
// shopmx schema is exposed via PostgREST; profile headers select it.
function svcHeaders(extra?: Record<string, string>): Record<string, string> {
  const k = serviceKey();
  return {
    apikey: k,
    Authorization: `Bearer ${k}`,
    "Accept-Profile": "shopmx",
    "Content-Profile": "shopmx",
    "Content-Type": "application/json",
    ...extra,
  };
}

export class UpstreamError extends Error {
  constructor(public status: number, public code: string) {
    super(`upstream ${status} ${code}`);
  }
}

async function parse(res: Response): Promise<any> {
  const text = await res.text();
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** Service-role REST call. path e.g. "staff_profiles?id=eq.<uuid>&select=*". */
export async function rest(
  method: string,
  path: string,
  body?: unknown,
  prefer = "return=representation",
): Promise<any> {
  const res = await fetch(`${base()}/rest/v1/${path}`, {
    method,
    headers: svcHeaders({ Prefer: prefer }),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await parse(res);
  if (!res.ok) {
    // PostgREST error body: {code, message, ...}; keep code only.
    throw new UpstreamError(res.status, data?.code ?? "rest_error");
  }
  return data;
}

export const rpc = (fn: string, args: Record<string, unknown>) =>
  rest("POST", `rpc/${fn}`, args);

// ------------------------------------------------------------- GoTrue API
function authHeaders(key: string, bearer?: string): Record<string, string> {
  return {
    apikey: key,
    Authorization: `Bearer ${bearer ?? key}`,
    "Content-Type": "application/json",
  };
}

async function authCall(
  method: string,
  path: string,
  key: string,
  body?: unknown,
  bearer?: string,
): Promise<any> {
  const res = await fetch(`${base()}/auth/v1/${path}`, {
    method,
    headers: authHeaders(key, bearer),
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const data = await parse(res);
  if (!res.ok) {
    throw new UpstreamError(
      res.status,
      data?.error_code ?? data?.code ?? "auth_error",
    );
  }
  return data;
}

export const adminCreateUser = (email: string, appMetadata: object) =>
  authCall("POST", "admin/users", serviceKey(), {
    email,
    email_confirm: true,
    app_metadata: appMetadata,
  });

export const adminGetUser = (id: string) =>
  authCall("GET", `admin/users/${id}`, serviceKey());

export const adminUpdateUser = (id: string, attrs: object) =>
  authCall("PUT", `admin/users/${id}`, serviceKey(), attrs);

export const adminDeleteUser = (id: string) =>
  authCall("DELETE", `admin/users/${id}`, serviceKey());

/** Magic-link token_hash for an existing user (service role). */
export async function adminMagicLinkTokenHash(
  email: string,
): Promise<string> {
  const data = await authCall(
    "POST",
    "admin/generate_link",
    serviceKey(),
    { type: "magiclink", email },
  );
  const hash = data?.hashed_token;
  if (typeof hash !== "string" || !hash) {
    throw new UpstreamError(502, "no_token_hash");
  }
  return hash;
}

/** Exchange token_hash for a session (anon key, as the client would). */
export const verifyMagicLink = (tokenHash: string) =>
  authCall("POST", "verify", anonKey(), {
    type: "magiclink",
    token_hash: tokenHash,
  });

/** Resolve the caller's Auth user from their Bearer token, or null. */
export async function callerUser(req: Request): Promise<any | null> {
  const auth = req.headers.get("authorization") ?? "";
  const token = auth.startsWith("Bearer ") ? auth.slice(7) : "";
  if (!token) return null;
  try {
    return await authCall("GET", "user", anonKey(), undefined, token);
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ staff claims
export const syntheticEmail = (staffId: string) =>
  `staff-${staffId}@shopmx.invalid`;

export function claimsFor(p: {
  shop_id: string;
  id: string;
  role: string;
  permissions: string[];
}): Record<string, unknown> {
  return {
    app: "shopmx",
    shop_id: p.shop_id,
    staff_id: p.id,
    role: p.role,
    permissions: [...p.permissions],
  };
}

function claimsDrifted(
  current: Record<string, unknown> | undefined,
  want: Record<string, unknown>,
): boolean {
  if (!current) return true;
  for (const k of ["app", "shop_id", "staff_id", "role"]) {
    if (current[k] !== want[k]) return true;
  }
  const a = [...((current.permissions as string[]) ?? [])].sort().join(",");
  const b = [...(want.permissions as string[])].sort().join(",");
  return a !== b;
}

/** Push claims to the Auth user if they differ from the profile. */
export async function syncClaims(p: StaffProfile): Promise<void> {
  if (!p.auth_user_id) return;
  const want = claimsFor(p);
  const user = await adminGetUser(p.auth_user_id);
  if (claimsDrifted(user?.app_metadata, want)) {
    await adminUpdateUser(p.auth_user_id, { app_metadata: want });
  }
}

/** Create the Auth user for a profile that has none; returns auth id. */
export async function provisionAuthUser(p: StaffProfile): Promise<string> {
  const user = await adminCreateUser(syntheticEmail(p.id), claimsFor(p));
  const rows = await rest(
    "PATCH",
    `staff_profiles?id=eq.${p.id}`,
    { auth_user_id: user.id },
  );
  if (!rows?.length) throw new UpstreamError(502, "profile_link_failed");
  return user.id as string;
}

export const publicStaff = (p: StaffProfile) => ({
  id: p.id,
  username: p.username,
  role: p.role,
  permissions: p.permissions,
  active: p.active,
});
