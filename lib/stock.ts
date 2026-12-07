// Shared stock helpers for v2.1: one rounding rule and one deduction
// expansion shared by checkout, returns restore, and quotation
// conversion, so the three paths cannot drift. These are pure
// functions: they make no database calls. Callers pass a product
// lookup and apply the returned needs inside their own transaction.
import type { Product, SaleItem, UnitLevel } from './db';

export const roundQty = (x: number): number => Math.round((x + Number.EPSILON) * 1000) / 1000;

export const formatQty = (x: number): string => { const r = roundQty(x); return Number.isInteger(r) ? String(r) : String(r).replace(/\.?0+$/, ''); };

export const round2 = (x: number): number => Math.round((x + Number.EPSILON) * 100) / 100;

// True when the product carries a non-empty recipe (a dish). Also
// imported by the POS page for its stock/quantity treatment.
export const hasRecipe = (p: Product): boolean => !!(p.recipe && p.recipe.length > 0);

// A levels list is usable only when it obeys the save rules: at most
// 3 entries, positive-integer factors strictly decreasing with each
// factor divisible by the next, last factor 1, non-empty names.
// Anything else falls back to today's single-number display.
export function validLevels(levels: UnitLevel[] | undefined): UnitLevel[] | undefined {
  if (!levels || levels.length === 0 || levels.length > 3) return undefined;
  for (const l of levels) {
    if (!l.name || !l.name.trim()) return undefined;
    if (!Number.isInteger(l.factor) || l.factor <= 0) return undefined;
  }
  if (levels[levels.length - 1].factor !== 1) return undefined;
  for (let i = 0; i < levels.length - 1; i++) {
    if (levels[i].factor <= levels[i + 1].factor) return undefined;
    if (levels[i].factor % levels[i + 1].factor !== 0) return undefined;
  }
  return levels;
}

// Largest-first breakdown of a base-unit stock quantity, e.g. stock
// 59 with [12, 1] -> "4 ဒါဇင် + 11 ခု".
// With no usable levels this returns EXACTLY today's strings:
// formatQty(stock) + ' ' + unit when showUnit, else formatQty(stock).
// Decimal stock: the integer part breaks down; the fractional
// remainder stays on the smallest level via formatQty.
export function formatLevels(stock: number, levels: UnitLevel[] | undefined, unit: string, showUnit = true): string {
  const valid = validLevels(levels);
  if (!valid) return showUnit ? formatQty(stock) + ' ' + unit : formatQty(stock);
  const rounded = roundQty(stock);
  if (!Number.isFinite(rounded) || rounded <= 0) return showUnit ? '0 ' + unit : '0';
  const whole = Math.floor(rounded);
  const frac = roundQty(rounded - whole);
  const parts: string[] = [];
  let rest = whole;
  for (let i = 0; i < valid.length; i++) {
    const lv = valid[i];
    const isLast = i === valid.length - 1;
    const count = isLast ? rest : Math.floor(rest / lv.factor);
    const amount = isLast && frac > 0 ? roundQty(count + frac) : count;
    if (amount > 0 || (isLast && parts.length === 0)) {
      parts.push(formatQty(amount) + ' ' + lv.name);
    }
    if (!isLast) rest = rest - count * lv.factor;
  }
  return parts.join(' + ');
}

// productId carries the product row's TRUE Dexie key at runtime
// (a number for ++id tables, despite the string-typed Product.id
// interface) so db.products.get()/update() in checkout hit the row.
export interface StockNeed { productId: string | number; amount: number; label: string; dishName?: string; }

export function expandDeductions(items: SaleItem[], getProduct: (id: string) => Product | undefined): StockNeed[] {
  const ingredientRaw = new Map<string, { trueKey: string | number; amount: number; label: string; dishName: string }>();
  const ownStock = new Map<string, { trueKey: string | number; amount: number; label: string }>();
  for (const item of items) {
    if (String(item.productId ?? '').startsWith('svc_')) continue;
    const realId = item.isBatch ? String(item.productId).replace('_batch', '') : String(item.productId);
    const product = getProduct(realId);
    if (product && product.isService) continue;
    // R2: the SNAPSHOT governs. A line with a non-empty recipeSnapshot
    // expands that snapshot regardless of the live product's current
    // recipe (or of whether the product still exists). A line with an
    // empty/missing snapshot takes the own-stock path (pre-2.1 sales
    // never deducted ingredients, so their lines have no snapshot).
    const snapshot = item.recipeSnapshot;
    if (snapshot && snapshot.length > 0) {
      for (const line of snapshot) {
        const ingredient = getProduct(line.ingredientId);
        const ingredientName = ingredient ? ingredient.name : line.ingredientId;
        const raw = item.quantity * line.qtyPerServing;
        const trueKey = ingredient ? ingredient.id! : line.ingredientId;
        const ingKey = String(trueKey);
        const existing = ingredientRaw.get(ingKey);
        if (existing) {
          existing.amount += raw;
        } else {
          ingredientRaw.set(ingKey, { trueKey, amount: raw, label: `${item.name} — ${ingredientName}`, dishName: item.name });
        }
      }
      continue;
    }
    const label = product ? product.name : item.name;
    const trueKey = product ? product.id! : realId;
    const ownKey = String(trueKey);
    if (item.isBatch) {
      const amount = item.quantity * (item.batchSize ?? 1);
      const existing = ownStock.get(ownKey);
      if (existing) existing.amount += amount;
      else ownStock.set(ownKey, { trueKey, amount, label });
    } else {
      // R2 conversion rule (same as sellFactor in POS): the factor
      // applies ONLY when sellUnit is set AND differs from unit AND
      // basePerSellUnit > 0, else 1.
      const factor = product && product.sellUnit && product.sellUnit !== product.unit && (product.basePerSellUnit ?? 0) > 0 ? product.basePerSellUnit! : 1;
      const amount = item.quantity * factor;
      const existing = ownStock.get(ownKey);
      if (existing) existing.amount += amount;
      else ownStock.set(ownKey, { trueKey, amount, label });
    }
  }
  const needs: StockNeed[] = [];
  ownStock.forEach((need) => {
    const amount = roundQty(need.amount);
    if (amount > 0) needs.push({ productId: need.trueKey, amount, label: need.label });
  });
  ingredientRaw.forEach((need) => {
    const amount = roundQty(need.amount);
    if (amount > 0) needs.push({ productId: need.trueKey, amount, label: need.label, dishName: need.dishName });
  });
  return needs;
}
