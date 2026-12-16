// staff-admin: POST, Authorization: Bearer <owner or staff token>
// Body {action, shop_id, staff_id?, username?, pin?, current_pin?,
//       role?, permissions?, active?}
// Actions: create | update | delete | unlock | change_own_pin
// delete = deactivate + ban Auth user (profile kept, active=false).
// Caller allowed: shop owner (shops.owner_auth_user_id), or staff of the
// shop with role admin / manage_users permission (checked against the DB
// profile, not stale JWT claims). change_own_pin: self only.
import {
  adminDeleteUser,
  adminUpdateUser,
  callerUser,
  claimsFor,
  err,
  isPermissions,
  isPin,
  isRole,
  isUsername,
  isUuid,
  json,
  preflight,
  provisionAuthUser,
  publicStaff,
  readBody,
  rest,
  rpc,
  serve,
  syncClaims,
  UpstreamError,
  type StaffProfile,
} from "../_shared/shopmx.ts";

const BAN = "876000h"; // ~100 years; "none" lifts it

async function getProfile(
  shopId: string,
  staffId: string,
): Promise<StaffProfile | null> {
  const rows = await rest(
    "GET",
    `staff_profiles?id=eq.${staffId}&shop_id=eq.${shopId}&select=*`,
  );
  return rows?.[0] ?? null;
}

/** True if removing/demoting target would leave the shop admin-less. */
async function isLastActiveAdmin(p: StaffProfile): Promise<boolean> {
  if (p.role !== "admin" || !p.active) return false;
  const rows = await rest(
    "GET",
    `staff_profiles?shop_id=eq.${p.shop_id}&role=eq.admin&active=is.true` +
      `&id=neq.${p.id}&select=id&limit=1`,
  );
  return !rows?.length;
}

async function setBanned(p: StaffProfile, banned: boolean): Promise<void> {
  if (!p.auth_user_id) return;
  await adminUpdateUser(p.auth_user_id, {
    ban_duration: banned ? BAN : "none",
    app_metadata: claimsFor(p),
  });
}

serve(async (req) => {
  const pre = preflight(req);
  if (pre) return pre;

  const body = await readBody(req);
  if (!body) return err(400, "bad_request");
  const { action, shop_id } = body;
  if (!isUuid(shop_id) || typeof action !== "string") {
    return err(400, "bad_request");
  }
  const ACTIONS = ["create", "update", "delete", "unlock", "change_own_pin"];
  if (!ACTIONS.includes(action)) return err(400, "bad_request");

  const caller = await callerUser(req);
  if (!caller?.id) return err(401, "unauthorized");
  const meta = caller.app_metadata ?? {};

  try {
    const shops = await rest(
      "GET",
      `shops?id=eq.${shop_id}&select=id,owner_auth_user_id`,
    );
    const shop = shops?.[0];
    if (!shop) return err(404, "shop_not_found");

    const isOwner = shop.owner_auth_user_id === caller.id;

    // Staff caller: identify via claims, authorise via fresh DB profile
    // (a just-demoted/deactivated admin's JWT must not keep working).
    let callerProfile: StaffProfile | null = null;
    if (
      meta.app === "shopmx" && meta.shop_id === shop_id &&
      isUuid(meta.staff_id)
    ) {
      callerProfile = await getProfile(shop_id, meta.staff_id);
      if (callerProfile && !callerProfile.active) callerProfile = null;
    }
    const canManage = isOwner ||
      (callerProfile !== null &&
        (callerProfile.role === "admin" ||
          callerProfile.permissions.includes("manage_users")));

    // ---------------------------------------------------- change_own_pin
    if (action === "change_own_pin") {
      const { staff_id, pin, current_pin } = body;
      if (!isUuid(staff_id) || !isPin(pin) || !isPin(current_pin)) {
        return err(400, "bad_request");
      }
      if (!callerProfile || callerProfile.id !== staff_id) {
        return err(403, "forbidden");
      }
      const rows = await rpc("verify_staff_pin", {
        p_shop_id: shop_id,
        p_username: callerProfile.username,
        p_pin: current_pin,
      });
      const row = Array.isArray(rows) ? rows[0] : null;
      if (row?.locked_until && new Date(row.locked_until) > new Date()) {
        return err(423, "locked", { locked_until: row.locked_until });
      }
      if (!row?.auth_user_id) return err(401, "invalid");
      await rpc("set_staff_pin", { p_staff_id: staff_id, p_pin: pin });
      return json(200, { ok: true });
    }

    if (!canManage) return err(403, "forbidden");

    // ------------------------------------------------------------ create
    if (action === "create") {
      const { username, pin, role, permissions } = body;
      if (
        !isUsername(username) || !isPin(pin) || !isRole(role) ||
        (permissions !== undefined && !isPermissions(permissions))
      ) {
        return err(400, "bad_request");
      }
      let profile: StaffProfile;
      try {
        const rows = await rest("POST", "staff_profiles", {
          shop_id,
          username: username.trim(),
          role,
          permissions: permissions ?? [],
          active: true,
        });
        profile = rows[0];
      } catch (e) {
        if (e instanceof UpstreamError && e.status === 409) {
          return err(409, "username_taken");
        }
        throw e;
      }
      try {
        profile.auth_user_id = await provisionAuthUser(profile);
        await rpc("set_staff_pin", { p_staff_id: profile.id, p_pin: pin });
      } catch (e) {
        // Roll back so a half-created staff can't squat the username.
        if (profile.auth_user_id) {
          await adminDeleteUser(profile.auth_user_id).catch(() => {});
        }
        await rest("DELETE", `staff_profiles?id=eq.${profile.id}`, undefined, "")
          .catch(() => {});
        throw e;
      }
      return json(201, { staff: publicStaff(profile) });
    }

    // Remaining actions target an existing staff member of this shop.
    const { staff_id } = body;
    if (!isUuid(staff_id)) return err(400, "bad_request");
    const target = await getProfile(shop_id, staff_id);
    if (!target) return err(404, "staff_not_found");

    // ------------------------------------------------------------ delete
    if (action === "delete") {
      if (await isLastActiveAdmin(target)) return err(409, "last_admin");
      const rows = await rest(
        "PATCH",
        `staff_profiles?id=eq.${target.id}`,
        { active: false, updated_at: new Date().toISOString() },
      );
      await setBanned(rows[0], true);
      return json(200, { ok: true, staff: publicStaff(rows[0]) });
    }

    // ------------------------------------------------------------ unlock
    if (action === "unlock") {
      const rows = await rest(
        "PATCH",
        `staff_secrets?staff_id=eq.${target.id}`,
        { failed_attempts: 0, locked_until: null },
      );
      if (!rows?.length) return err(409, "no_pin");
      return json(200, { ok: true });
    }

    // ------------------------------------------------------------ update
    const { username, pin, role, permissions, active } = body;
    if (
      (username !== undefined && !isUsername(username)) ||
      (pin !== undefined && !isPin(pin)) ||
      (role !== undefined && !isRole(role)) ||
      (permissions !== undefined && !isPermissions(permissions)) ||
      (active !== undefined && typeof active !== "boolean")
    ) {
      return err(400, "bad_request");
    }
    const losesAdmin = (role !== undefined && role !== "admin") ||
      active === false;
    if (losesAdmin && (await isLastActiveAdmin(target))) {
      return err(409, "last_admin");
    }
    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (username !== undefined) patch.username = username.trim();
    if (role !== undefined) patch.role = role;
    if (permissions !== undefined) patch.permissions = permissions;
    if (active !== undefined) patch.active = active;

    let updated: StaffProfile;
    try {
      const rows = await rest(
        "PATCH",
        `staff_profiles?id=eq.${target.id}`,
        patch,
      );
      updated = rows[0];
    } catch (e) {
      if (e instanceof UpstreamError && e.status === 409) {
        return err(409, "username_taken");
      }
      throw e;
    }
    if (pin !== undefined) {
      await rpc("set_staff_pin", { p_staff_id: target.id, p_pin: pin });
    }
    // Provision Auth user if missing (e.g. seeded profile), else sync
    // claims + ban state so changes bite immediately.
    if (!updated.auth_user_id && updated.active) {
      updated.auth_user_id = await provisionAuthUser(updated);
    } else if (updated.auth_user_id) {
      if (active !== undefined) {
        await setBanned(updated, !updated.active);
      } else {
        await syncClaims(updated);
      }
    }
    return json(200, { ok: true, staff: publicStaff(updated) });
  } catch (e) {
    console.error(
      "staff-admin failed",
      e instanceof UpstreamError ? `${e.status} ${e.code}` : "internal",
    );
    return err(500, "server");
  }
});
