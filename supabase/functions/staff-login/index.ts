// staff-login: POST {shop_id, username, pin}
//   200 {access_token, refresh_token, expires_in, staff:{id,username,role,permissions}}
//   401 {error:'invalid'}            wrong PIN / unknown / inactive / unprovisioned
//   423 {error:'locked', locked_until}
// PIN check + lockout live in shopmx.verify_staff_pin (service_role only).
// Session is minted via Admin generateLink (magiclink) -> verifyOtp.
import {
  err,
  isPin,
  isUuid,
  isUsername,
  json,
  preflight,
  readBody,
  rpc,
  serve,
  syncClaims,
  syntheticEmail,
  adminMagicLinkTokenHash,
  UpstreamError,
  verifyMagicLink,
} from "../_shared/shopmx.ts";

serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  const body = await readBody(req);
  if (!body) return err(400, "bad_request");
  const { shop_id, username, pin } = body;
  if (!isUuid(shop_id) || !isUsername(username) || !isPin(pin)) {
    return err(400, "bad_request");
  }

  try {
    const rows = await rpc("verify_staff_pin", {
      p_shop_id: shop_id,
      p_username: username.trim(),
      p_pin: pin,
    });
    // Unknown / inactive / no PIN set -> no row. Wrong PIN -> row with
    // auth_user_id null (locked_until set when this failure tripped the
    // lockout). Correct PIN -> auth_user_id set, locked_until null.
    const row = Array.isArray(rows) ? rows[0] : null;
    if (!row) return err(401, "invalid");
    if (row.locked_until && new Date(row.locked_until) > new Date()) {
      return err(423, "locked", { locked_until: row.locked_until });
    }
    if (!row.auth_user_id) return err(401, "invalid");

    // Claims must be current before minting, else RLS sees stale role.
    await syncClaims({
      id: row.staff_id,
      shop_id,
      auth_user_id: row.auth_user_id,
      username: username.trim(),
      role: row.role,
      permissions: row.permissions ?? [],
      active: true,
    });

    const tokenHash = await adminMagicLinkTokenHash(
      syntheticEmail(row.staff_id),
    );
    const session = await verifyMagicLink(tokenHash);
    if (!session?.access_token) return err(401, "invalid");

    return json(200, {
      access_token: session.access_token,
      refresh_token: session.refresh_token,
      expires_in: session.expires_in,
      staff: {
        id: row.staff_id,
        username: username.trim(),
        role: row.role,
        permissions: row.permissions ?? [],
      },
    });
  } catch (e) {
    // Log status/code only — never PIN or tokens.
    console.error(
      "staff-login failed",
      e instanceof UpstreamError ? `${e.status} ${e.code}` : "internal",
    );
    return err(500, "server");
  }
});
