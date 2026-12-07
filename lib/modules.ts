// Shop modules (v2.3 §2–§3): defaults, one-time detection, and the
// boot-gate entry point. Pure helpers plus one Dexie read/write;
// no UI imports, no settings-merge reads.
//
// Detection runs ONCE, at first boot after the upgrade, in the
// AppLayout gate before first render. It reads the RAW settings row
// (db.settings.toCollection().first()) — never the getSettings()
// merge, which would see the all-OFF defaults and re-run every boot,
// overwriting manual toggles. If the raw row already carries a
// 'modules' field, detection merges in any keys added by a
// later version (fees/courses in v2.4, loyalty in v2.7) without
// touching the existing toggles, and skips only when every key is
// present. Loyalty differs from fees/courses: a missing loyalty key
// is filled by RUNNING the loyalty probes, never by writing false
// unconditionally (that would auto-OFF points-using shops). On any failure it returns false so boot proceeds
// Core-only, and the next launch retries.
import { db, saveSettings, type ShopModules } from './db';

export const DEFAULT_MODULES: ShopModules = {
  service: false,
  units: false,
  recipe: false,
  tables: false,
  expiry: false,
  fees: false,
  courses: false,
  loyalty: false,
  stocktake: false,
};

// Minimal shape shared by sale and credit items for detection.
interface ItemProbe {
  productId?: string;
  recipeSnapshot?: readonly unknown[];
  modifiers?: readonly unknown[];
}

const itemIsService = (it: ItemProbe): boolean =>
  String(it.productId ?? '').startsWith('svc_');

const itemHasRecipe = (it: ItemProbe): boolean =>
  (it.recipeSnapshot ?? []).length > 0 || (it.modifiers ?? []).length > 0;

async function detectService(): Promise<boolean> {
  const p = await db.products
    .filter(p => p.isService === true || (p.labourRatePerSqFt ?? 0) > 0)
    .first();
  if (p) return true;
  const s = await db.sales.filter(s => (s.items ?? []).some(itemIsService)).first();
  if (s) return true;
  const c = await db.credits.filter(c => (c.items ?? []).some(itemIsService)).first();
  return !!c;
}

async function detectUnits(): Promise<boolean> {
  // Existence probe only: decimal selling, a sell unit that differs
  // from the stock unit, a conversion factor, or a batch mode.
  // basePerSellUnit counts only when it is a usable factor (> 0).
  const p = await db.products
    .filter(p =>
      p.allowDecimal === true ||
      (p.sellUnit != null && p.sellUnit !== '' && p.sellUnit !== p.unit) ||
      (p.basePerSellUnit ?? 0) > 0 ||
      p.batchEnabled === true)
    .first();
  return !!p;
}

async function detectRecipe(): Promise<boolean> {
  const p = await db.products
    .filter(p => (p.recipe ?? []).length > 0 || (p.modifierGroups ?? []).length > 0)
    .first();
  if (p) return true;
  const s = await db.sales.filter(s => (s.items ?? []).some(itemHasRecipe)).first();
  if (s) return true;
  const c = await db.credits.filter(c => (c.items ?? []).some(itemHasRecipe)).first();
  return !!c;
}

async function detectTables(): Promise<boolean> {
  if ((await db.diningTables.count()) > 0) return true;
  const s = await db.sales
    .filter(s => s.tableId != null || (s.tableName ?? '') !== '' || (s.orderType ?? '') !== '')
    .first();
  return !!s;
}

async function detectExpiry(): Promise<boolean> {
  const p = await db.products.filter(p => !!p.expiryDate).first();
  return !!p;
}

// Loyalty probes (v2.7 design section 2.2): existence probes
// only, read-only. Auto-ON iff ANY probe fires. P3 reads the RAW
// settings row field, never the getSettings() merge default.
export async function detectLoyalty(): Promise<boolean> {
  const c = await db.customers.filter(c => (c.points || 0) > 0).first();
  if (c) return true;
  const s = await db.sales.filter(s => (s.pointsEarned || 0) > 0 || (s.pointsRedeemed || 0) > 0).first();
  if (s) return true;
  const raw = await db.settings.toCollection().first();
  const rate = (raw as unknown as { pointsPerAmount?: number } | undefined)?.pointsPerAmount;
  return rate !== undefined && rate !== 1000;
}

// Stock-take probes (v2.8, fees/courses class — no probe can
// fire at first boot post-v2.7): P1 any stockLogs row with the
// stock-take reason (the reason code is new in this version); P2
// any stockTakes row (the table is new in this version); P3 the
// raw settings row already carries stocktake set. The probes are
// evaluated and recorded so the gate stays honest if the tables
// ever pre-exist; the RESULT is false by construction on a fresh
// upgrade. Explicitly REJECTED: probing product counts / stock>0
// (would auto-ON nearly every shop, including service shops).
export async function detectStocktake(): Promise<boolean> {
  const log = await db.stockLogs.filter(l => l.reason === 'စတော့ကောက်').first();
  if (log) return true;
  if ((await db.stockTakes.count()) > 0) return true;
  const raw = await db.settings.toCollection().first();
  const flag = (raw as unknown as { modules?: { stocktake?: unknown } } | undefined)?.modules?.stocktake;
  return flag === true;
}

export async function detectModules(): Promise<ShopModules> {
  const [service, units, recipe, tables, expiry, loyalty, stocktake] = await Promise.all([
    detectService(),
    detectUnits(),
    detectRecipe(),
    detectTables(),
    detectExpiry(),
    detectLoyalty(),
    detectStocktake(),
  ]);
  return { service, units, recipe, tables, expiry, fees: false, courses: false, loyalty, stocktake };
}

// Module-level promise guard: StrictMode double-invokes the boot
// effect, so concurrent calls share one detection run.
let initPromise: Promise<boolean> | null = null;

export function ensureModulesInitialized(): Promise<boolean> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      const raw = await db.settings.toCollection().first();
      if (raw && raw.modules && raw.modules.service !== undefined && raw.modules.units !== undefined && raw.modules.recipe !== undefined && raw.modules.tables !== undefined && raw.modules.expiry !== undefined && raw.modules.fees !== undefined && raw.modules.courses !== undefined && raw.modules.loyalty !== undefined && raw.modules.stocktake !== undefined) return true;
      if (raw && raw.modules) {
        // v2.3/v2.4/v2.5 row: keep every existing toggle exactly as
        // the owner set it; add only missing keys. fees/courses keep
        // the v2.4 rule (OFF when absent — no probe could exist).
        // loyalty is DIFFERENT (v2.7 design section 2.3 state b):
        // when absent, run ONLY the loyalty probes and merge the
        // result, touching no existing key. Writing false here
        // unconditionally would auto-OFF every points-using shop.
        const modules: ShopModules = {
          ...raw.modules,
          fees: raw.modules.fees ?? false,
          courses: raw.modules.courses ?? false,
          loyalty: raw.modules.loyalty ?? (await detectLoyalty()),
          stocktake: raw.modules.stocktake ?? (await detectStocktake()),
        };
        await saveSettings({ modules });
        return true;
      }
      const modules = await detectModules();
      await saveSettings({ modules });
      return true;
    } catch {
      // Never block boot: Core-only this launch, retry next launch.
      initPromise = null;
      return false;
    }
  })();
  return initPromise;
}
