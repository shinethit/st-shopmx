import Dexie, { type Table } from 'dexie';

// One ingredient line of a dish's recipe. qtyPerServing is in the INGREDIENT's
// BASE (stock) unit — see §B.3. No nested recipes: an ingredient must not
// itself carry a recipe (enforced at save, §B.4).
export interface RecipeLine {
  ingredientId: string;
  qtyPerServing: number; // > 0, up to 3 decimals
}

export interface ModifierOption {
  id: string;            // stable, e.g. opt_<Date.now()> created in the editor
  name: string;
  priceDelta: number;    // MMK added per line unit; may be 0; must not be negative in 2.1
}

export interface ModifierGroup {
  id: string;
  name: string;          // e.g. "အရွယ်", "အချို", "Topping"
  required: boolean;     // true = a choice is mandatory before the dish can be added
  multi: boolean;        // true = several options may be chosen; false = at most one
  options: ModifierOption[];
}

// One option the customer actually chose, snapshotted on the sale line.
export interface SelectedModifier {
  groupId: string;
  groupName: string;
  optionId: string;
  optionName: string;
  priceDelta: number;
}

// Area (sq-ft) labour snapshot. Service lines only in 2.1 (§G.4).
export interface AreaPricing {
  widthFt: number;       // > 0, up to 2 decimals
  lengthFt: number;      // > 0, up to 2 decimals
  ratePerSqFt: number;   // MMK per sq ft, > 0
  sqFt: number;          // widthFt * lengthFt, rounded to 2 decimals, stored for the receipt
}

export interface DiningTable {
  id?: number;
  name: string;          // e.g. "Table 1", "A1" — unique per shop (enforced at save)
  capacity?: number;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Quotation {
  id?: number;
  quoteNo: string;       // "QT-yyyyMMddHHmmss", see §H.1
  customerId?: string;
  customerName: string;
  customerPhone?: string;
  items: SaleItem[];     // full snapshot: modifiers, isGift, area, recipeSnapshot
  subtotal: number;
  discountAmount: number;
  discountType: 'fixed' | 'percent';
  discountValue: number;
  taxAmount?: number;
  total: number;
  tableId?: number;
  tableName?: string;
  orderType?: 'dine-in' | 'takeaway' | 'delivery';
  validUntil: number;    // unix ms; default = createdAt + 7 days (§H.4, DQ-H1)
  status: 'draft' | 'sent' | 'accepted' | 'expired' | 'converted';
  notes?: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
  convertedSaleId?: string;
}

export interface FeePlan {
  id?: string;
  name: string;
  grade: string;
  amount: number;                 // > 0
  period: 'monthly' | 'term';
  dueDay?: number;                // 1–31, monthly only
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Student {
  id?: string;
  studentId?: string;             // optional permanent number; exact-duplicate blocked
  name: string;
  grade: string;                  // free text
  guardianName: string;
  guardianPhone: string;
  customerId?: string;            // optional link to a customers row (payer)
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface FeeBill {
  id?: string;
  billNo: string;                 // FB-yyyyMMddHHmmss
  studentId: string;
  studentName: string;            // snapshot
  grade: string;                  // snapshot
  planId?: string;
  planName: string;               // snapshot
  periodLabel: string;            // e.g. "2026 ဇွန်" / "Term 1 2026"
  amount: number;
  discountAmount: number;
  discountType: 'fixed' | 'percent';
  discountValue: number;
  discountReason?: string;
  total: number;                  // amount − discountAmount, ≥ 0
  paidAmount: number;
  status: 'open' | 'partial' | 'paid' | 'void';
  dueDate?: number;
  voidReason?: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface FeePayment {
  id?: string;
  billId?: string;                // exactly one of billId / enrollmentId set
  enrollmentId?: string;          // exactly one of billId / enrollmentId set
  amount: number;                 // > 0, capped at remaining
  method: 'cash' | 'kpay' | 'card';
  note?: string;
  createdBy: string;
  createdAt: number;
}

export interface Course {
  id?: string;
  name: string;
  description?: string;
  fee: number;                    // ≥ 0; 0 = free
  trainer?: string;
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface CourseBatch {
  id?: string;
  courseId: string;
  name: string;                   // unique per course among ACTIVE batches
  startDate?: number;
  endDate?: number;               // must be ≥ startDate when both set
  schedule: string;               // free-text label ONLY — not a timetable
  capacity?: number;              // empty = unlimited; else positive integer
  trainer?: string;               // overrides course trainer for display
  active: boolean;
  createdAt: number;
  updatedAt: number;
}

export interface Enrollment {
  id?: string;
  batchId: string;
  studentId?: string;             // exactly one of studentId / customerId set
  customerId?: string;            // exactly one of studentId / customerId set
  name: string;                   // snapshot
  phone?: string;                 // snapshot
  courseName: string;             // snapshot
  batchName: string;              // snapshot
  total: number;
  discountAmount: number;
  discountType: 'fixed' | 'percent';
  discountValue: number;
  discountReason?: string;
  paidAmount: number;
  status: 'open' | 'partial' | 'paid' | 'cancelled';
  cancelReason?: string;
  createdBy: string;
  createdAt: number;
  updatedAt: number;
}

export interface UnitLevel {
  name: string;
  // How many BASE units one of this level holds (e.g. 12 for a dozen).
  factor: number;
}

export interface Product {
  id?: string;
  name: string;
  sku?: string;            // Stock Keeping Unit — ကိုယ်ပိုင် ကုဒ်
  barcode: string;
  price: number;
  cost: number;
  lastPurchasePrice: number;
  stock: number;
  unit: string;
  // Optional packaging levels, largest first; the last entry is the
  // base unit itself (factor 1, name === unit). Absent/empty means
  // today's single-unit behaviour. Stored in base units everywhere.
  unitLevels?: UnitLevel[];
  category: string;
  markupPct?: number;        // per-product markup override (e.g. 30 = 30%)
  expiryDate?: number;       // unix timestamp of expiry
  imageBase64?: string;      // local photo bytes (offline fallback)
  imageUrl?: string;         // Cloudinary URL (preferred when online)
  imagePublicId?: string;
  imagePending?: boolean;    // local bytes waiting for a Cloudinary upload
  uid?: string;
  isService?: boolean;
  reorderPoint?: number;     // alert when stock <= this
  barcodeEnabled?: boolean;
  // Batch/Package fields
  batchEnabled?: boolean;      // ပစ္စည်းကို Batch ဖြင့် ရောင်းနိုင်သလား
  batchSize?: number;          // 1 Batch = batchSize pcs (e.g. 12 for dozen)
  batchUnit?: string;          // Batch unit name (e.g. 'Dozen', 'Box', 'Pack')
  batchPrice?: number;         // Batch ရောင်းဈေး (optional, auto-calc if not set)
  recipe?: RecipeLine[];            // present + non-empty = "dish with recipe" (§B)
  modifierGroups?: ModifierGroup[]; // embedded on the product (§C.5)
  allowDecimal?: boolean;           // weighed / measured-length selling (§G.1)
  sellUnit?: string;                // e.g. "pyi", "ft", "yard" (§G.2)
  basePerSellUnit?: number;         // base units per 1 sell unit, > 0 (§G.2)
  labourRatePerSqFt?: number;       // optional default rate, service products only (§G.4)
  updatedAt: number;
}


export interface PriceLog {
  id?: number;
  productId: string;
  productName: string;
  oldPrice: number;
  newPrice: number;
  changedBy: string;
  saleId?: string;
  createdAt: number;
}

export interface Supplier {
  id?: string;
  name: string;
  phone?: string;
  address?: string;
  notes?: string;
  balance: number;           // positive = we owe them
  createdAt: number;
  updatedAt: number;
}

export interface PurchaseOrder {
  id?: string;
  supplierId?: string;
  supplierName: string;
  items: PurchaseItem[];
  totalCost: number;
  paid: number;              // amount paid
  status: 'draft' | 'received' | 'partial';
  notes?: string;
  createdBy: string;
  createdAt: number;
  receivedAt?: number;
}

export interface PurchaseItem {
  productId: string;
  productName: string;
  qty: number;
  costPerUnit: number;
}

export interface CashSession {
  id?: number;
  openedBy: string;
  openedAt: number;
  openingCash: number;
  closedAt?: number;
  closingCash?: number;
  closedBy?: string;
  expectedCash?: number;
  notes?: string;
}

export interface Asset {
  id?: string;
  name: string;
  category: 'tool' | 'furniture' | 'equipment' | 'vehicle' | 'other';
  serialNo?: string;
  purchaseDate: number;       // unix timestamp
  purchasePrice: number;
  supplier?: string;
  location?: string;          // ဘယ်နေရာမှာ ရှိသလဲ
  condition: 'good' | 'fair' | 'poor' | 'retired';
  depreciationYears?: number; // useful life in years (for straight-line)
  warrantyExpiry?: number;    // unix timestamp
  notes?: string;
  imageBase64?: string;      // bare base64 (offline fallback; prefix added at display)
  imageUrl?: string;         // Cloudinary URL (preferred when online)
  imagePublicId?: string;
  imagePending?: boolean;
  uid?: string;
  createdAt: number;
  updatedAt: number;
}

export interface AssetRepair {
  id?: number;
  assetId: string;
  date: number;
  cost: number;
  description: string;
  repairedBy?: string;
  createdAt: number;
}

export interface Customer {
  id?: string;
  customerId: string;
  name: string;
  phone: string;
  points: number;
  totalSpent: number;
  // Peak spend watermark (v2.7 repair, DQ-3 never-downgrade):
  // the highest lifetime totalSpent ever reached. Optional and
  // schemaless — NO Dexie bump, NO stored tier field; the tier
  // stays computed-on-read from max(totalSpent, peakTotalSpent).
  // Raised ONLY by the paid-sale checkout write; returns never
  // touch it. Absent rows seed lazily (peak ?? totalSpent).
  peakTotalSpent?: number;
  createdAt: number;
}

export interface Sale {
  id?: string;
  items: SaleItem[];
  total: number;
  subtotal: number;
  discountAmount: number;
  discountType: 'fixed' | 'percent';
  discountValue: number;
  taxAmount?: number;
  customerId?: string;
  // Display-name snapshot for return reprints (v2.7 repair): the
  // Returns page already reads s.customerName / selectedSale's
  // customerName, but no writer stored it. POS writing it is a
  // SEPARATE decision — NOT added in this round; the field stays
  // optional so unwritten rows keep reading undefined.
  customerName?: string;
  pointsEarned: number;
  pointsRedeemed: number;
  returnedItems?: Record<string, number>;
  tableId?: number;
  tableName?: string;
  orderType?: 'dine-in' | 'takeaway' | 'delivery';
  paymentMethod: 'cash' | 'kpay' | 'card';
  kpayPhone?: string;          // KPay ဖုန်းနံပါတ်
  // v3.2 (DQ-5): cash tendered by the customer and change given.
  // Only written for cash sales; the receipt prints them.
  tenderedAmount?: number;
  changeAmount?: number;
  createdAt: number;
  synced: number;
  createdBy: string;
  uid?: string;              // Firestore doc id (section 4.3)
  updatedAt?: number;        // client-stamped ms, LWW clock (section 5.4)
  isReturn?: boolean;
  returnReason?: string;
  originalSaleId?: string;
  // Refund method (v2.7): on every new return row, paymentMethod
  // holds the CHOSEN refund channel (the cash-effect channel) and
  // refundMethod repeats it, so readers never infer which field
  // means what. originalPaymentMethod preserves the sale's method.
  refundMethod?: 'cash' | 'kpay' | 'card';
  originalPaymentMethod?: 'cash' | 'kpay' | 'card';
}

export interface SaleItem {
  productId: string;
  name: string;
  price: number;
  quantity: number;
  discountAmount: number;
  discountType: 'fixed' | 'percent';
  discountValue: number;
  isGift?: boolean;        // true = gift / FOC item (free, stock still deducted)
  isBatch?: boolean;       // true = selling by batch/package
  batchSize?: number;      // how many pcs per batch
  batchUnit?: string;      // e.g. 'Dozen'
  lineKey?: string;                 // cart-line identity (§C.2); plain lines: == productId
  basePrice?: number;               // dish base price before modifier deltas (§C.3)
  modifiers?: SelectedModifier[];   // chosen options, snapshot at sale time
  recipeSnapshot?: RecipeLine[];    // recipe as it was at sale time (§B.6)
  area?: AreaPricing;               // service-labour lines only (§G.4)
}

export interface InventoryVoucher {
  id?: string;
  voucherNo: string;
  items: VoucherItem[];
  totalCost: number;
  supplier?: string;
  supplierPhone?: string;
  supplierNote?: string;
  photoBase64?: string;
  photoUrl?: string;         // Cloudinary URL (preferred when online)
  photoPublicId?: string;
  photoPending?: boolean;    // local bytes waiting for a Cloudinary upload
  supplierAddress?: string;
  createdAt: number;
  synced: number;
  uid?: string;
  updatedAt?: number;
}

export interface VoucherItem {
  productId: string;
  name: string;
  quantity: number;
  purchasePrice: number;
  unit: string;
}

export interface User {
  id?: string;
  staffId?: string;          // Supabase staff_profiles.id (uuid); absent on legacy rows cleared at upgrade
  username: string;
  role: 'admin' | 'cashier' | 'manager';
  permissions: string[];
  pinSalt?: string;          // base64 PBKDF2 salt (section 3.6); never the PIN itself
  pinHash?: string;          // base64 PBKDF2 hash (section 3.6)
  pinKdf?: string;           // 'pbkdf2-sha256'
  pinIterations?: number;
  lockedUntil?: number;      // unix ms; PIN login refused while in the future
  active: boolean;
  lastLoginAt?: number;
  createdAt: number;
  updatedAt?: number;
  uid?: string;              // sync identity (= staffId for staff rows when present)
}

export interface SyncQueueEntry {
  id?: number;
  table: string;             // Dexie table name
  uid: string;               // sync document uid (shop_documents.uid)
  op: 'upsert' | 'delete';
  createdAt: number;
  attempts: number;
  lastError?: string;
  nextRetryAt?: number;
  delta?: number;            // stock delta (products only, section 5.4)
  baseStock?: number;        // stock the delta was computed from
  baseUpdatedAt?: number;    // updatedAt the write replaced (staff LWW discard)
}

export interface SyncLog {  // append-only log (never synced)
  id?: number;
  lastSync: number;
  status: 'success' | 'error';
  message?: string;
}

export interface Expense {
  id?: string;
  description: string;
  amount: number;
  category: string;
  date: number;
  createdAt: number;
  // v3.2 (DQ-9): how the expense was paid. Rows written before
  // v3.2 carry no method and are treated as cash everywhere
  // (the Cash formula gates on (method ?? 'cash') === 'cash'),
  // so old data never changes meaning.
  method?: 'cash' | 'kpay' | 'card';
}

export interface AuthSession {
  id?: number;
  staffId: string;           // staff doc id, or '__owner__' for the provisional owner identity
  shopUid: string;           // Supabase shop_id (uuid) of the signed-in shop
  loginAt: number;
}

// အကြွေး (Credit)
export interface Credit {
  id?: string;
  customerId?: string;       // linked customer (optional)
  customerName: string;      // ဝယ်သူအမည် / ပေးသွင်းသူအမည်
  customerPhone: string;
  creditType: 'sale' | 'purchase'; // sale=အကြွေးရောင်း, purchase=အကြွေးဝယ်
  supplierName?: string;     // purchase credit only
  items: SaleItem[];         // ဘာတွေ အကြွေးယူသလဲ
  total: number;             // စုစုပေါင်း အကြွေးပမာဏ
  paidAmount: number;        // ပြန်ပေးပြီးသော ပမာဏ
  status: 'open' | 'partial' | 'paid';
  returnedItems?: Record<string, number>;  // v2.7: credit returns, same lineKey rule as Sale
  dueDate?: number;          // ရေးမင်းနေ့ (optional)
  // v3.2 (DQ-5): cash part tendered at a partial credit sale
  // and the change given on that cash part.
  tenderedAmount?: number;
  changeAmount?: number;
  createdAt: number;
  createdBy: string;
  synced: number;
  uid?: string;
  updatedAt?: number;
}

export interface CreditPayment {
  id?: string;
  creditId: string;
  amount: number;
  method?: 'cash' | 'kpay' | 'card';  // v2.7: settlement method; negative audit rows carry the refund method
  note?: string;
  createdAt: number;
  createdBy: string;
  uid?: string;
  updatedAt?: number;
}

// App Settings (Shop + KPay + Printer + Sync)
// Cash movements (v2.7, refund design section 4.1): the ONLY cash
// channel for credit returns, standalone refunds and cash credit
// settlements. Sale-attached refunds NEVER write a movement (the
// negative Sale row is their channel); saleId stays unset for them.
// amount is ALWAYS > 0; direction comes from type. sessionId is
// captured at write time; undefined means no session was open and
// the movement belongs to NO session, ever. Local-only: not in
// SYNC_TABLES / SYNC_HOOK_TABLES — the cloud phase owns sync.
export interface CashMovement {
  id?: number;
  sessionId?: number;
  type: 'refund' | 'cashIn' | 'cashOut' | 'creditSettlement';
  amount: number;
  method: 'cash' | 'kpay' | 'card';
  saleId?: string;
  creditId?: string;
  reason?: string;
  customerName?: string;
  createdBy: string;
  createdAt: number;
  uid?: string;              // sync identity — Dexie hook assigns (phase 2: now synced)
  updatedAt?: number;
}

// Stock logs (v2.7, refund design section 9.1): APPEND-ONLY audit
// for AdjustModal removals/additions and edit-form stock sets. No
// update/delete code path may exist for this table. POS checkout,
// returns restock, voucher intake and PO receive are NOT logged
// here — each already has a source document. costAtWriteOff is a
// snapshot because Product.cost is mutable. Synced since phase 2.
export interface StockLog {
  id?: number;
  productId: string;
  productName: string;
  oldStock: number;
  newStock: number;
  delta: number;
  reason: string;
  note?: string;
  costAtWriteOff: number;
  value: number;
  unit?: string;  // v2.7 repair: base-unit name snapshot for history level formatting
  // Take reference (v2.8): the uid of the stock take that wrote
  // this row, if any. Optional so v2.7 rows stay valid; the
  // history list looks the take number up by uid at render.
  // Local-only with the rest of the stockLogs table (cloud-phase
  // handoff owns its sync); it travels in no sync payload yet.
  takeUid?: string;
  createdBy: string;
  createdAt: number;
  uid?: string;              // sync identity — Dexie hook assigns (phase 2: now synced)
  updatedAt?: number;
}

// Stock takes (v2.8): header + lines. A take freezes the system
// quantity and cost at start; countedQty null means uncounted and
// a typed 0 IS a count. varianceQty is computed on read, never
// stored. Draft -> completed is terminal; drafts are never
// deleted; a wrong completed take is corrected by a NEW take.
export interface StockTake {
  id?: number;
  uid?: string;                 // sync doc id — Dexie creating hook assigns
  takeNo: string;               // 'ST-yyyyMMddHHmmss' (display only)
  title?: string;               // free text; defaults to takeNo
  scope: 'all' | 'category';    // which products were snapshotted
  categoryName?: string;        // set iff scope === 'category'
  status: 'draft' | 'completed';// 'completed' is terminal
  startedBy: string;            // session?.username at creation
  startedAt: number;
  completedBy?: string;         // session?.username at apply
  completedAt?: number;
  lineCount: number;            // lines created at snapshot
  countedCount: number;         // lines with countedQty != null (maintained by the count screen)
  totalVarianceValue: number;   // sum |varianceQty| x costAtTake over variance lines, frozen at apply
  note?: string;
  createdAt: number;
  updatedAt: number;            // client-stamped ms on every write (sync LWW key)
}

export interface StockTakeLine {
  id?: number;
  uid?: string;
  takeId: number;               // local FK — Dexie-side join key (numeric, like feePayments.billId)
  takeUid?: string;             // sync FK — filled from the header uid at serialize time
  productId: string;            // local product key as stored today (numeric id as string; never resolved)
  productUid?: string;          // sync FK — uid of the product row (serialize branch)
  productName: string;          // SNAPSHOT — names change; the line must not
  systemQty: number;            // SNAPSHOT — product.stock at take start, base units, frozen
  countedQty: number | null;    // null = not yet counted; a typed 0 IS a count
  costAtTake: number;           // SNAPSHOT — product.cost at take start (frozen)
  unit?: string;                // SNAPSHOT — product.unit at take start (display only)
  countedBy?: string;           // session?.username that last edited countedQty
  countedAt?: number;
  note?: string;                // per-line note
  createdAt: number;
  updatedAt: number;
}

// Shop-type module toggles. Core features (sales, quotations,
// inventory, dashboard) are always on; each flag gates only the
// creation/entry UI of its module. History is never gated.
export interface ShopModules {
  service: boolean;
  units: boolean;
  recipe: boolean;
  tables: boolean;
  expiry: boolean;
  fees: boolean;     // NEW in 2.4 — default OFF
  courses: boolean;  // NEW in 2.4 — default OFF
  loyalty: boolean;  // NEW in 2.7 — Loyalty + Tiers, default OFF
  stocktake: boolean;  // NEW in 2.8 — Stock-Take, default OFF
}

export interface AppSettings {
  id?: number;
  // Shop identity
  shopId: string;            // display string only; cloud isolation uses cloudShopId
  shopName: string;
  shopAddress: string;
  shopPhone: string;
  shopLogo: string;          // base64 logo bytes (offline fallback)
  shopLogoUrl: string;       // Cloudinary URL (preferred when online)
  shopLogoPublicId?: string;
  shopLogoPending?: boolean;
  // KPay
  kpayPhone: string;
  kpayName: string;
  kpayQrImage: string;       // base64 QR bytes (offline fallback)
  kpayQrImageUrl: string;    // Cloudinary URL (preferred when online)
  kpayQrPublicId?: string;
  kpayQrPending?: boolean;
  // Printer
  paperSize: '80mm' | '58mm' | 'a5';
  showPrintPreview: boolean;
  printCopies: number;        // 1-3, default 1 (v2.6)
  printHeaderLine: string;    // optional line under the shop name (v2.6)
  autoPrintReceipt: boolean;  // print the receipt right after checkout (v2.6)
  printConnection: 'dialog' | 'usb' | 'bluetooth'; // default 'dialog' (v2.6)
  kitchenPrinter: 'same' | 'separate'; // direct-path kitchen destination (v2.6)
  reportPaperSize: 'a4' | 'a5' | '80mm'; // EOD/cash reports (v2.6)
  btServiceUuid: string;       // BLE GATT service UUID, XPrinter default (v2.6)
  btWriteUuid: string;         // BLE write characteristic UUID (v2.6)
  btNotifyUuid: string;        // BLE notify characteristic UUID (v2.6)
  // Absent on pre-v2.3 rows: getSettings() merges DEFAULT_SETTINGS.
  // The one-time detection reads the RAW row, never this merge.
  modules?: ShopModules;
  // Monthly fixed cost (Ks/month) for the Analysis break-even
  // card (v3.5): rent, salaries and other costs that do not
  // change with sales. Optional, like modules: absent on
  // pre-v3.5 rows, where getSettings() merges the default 0.
  // 0 means "not entered" — the card prompts instead of
  // computing from an invented or zero fixed cost.
  monthlyFixedCost?: number;
  receiptFooter: string;     // custom footer text e.g. "ကျေးဇူးတင်ပါသည်"
  // Sync
  // Business rules
  pointsPerAmount: number;   // e.g. 1 point per 1000 MMK
  // Loyalty + Tiers (v2.7): all tunable parameters are editable
  // Settings, so retuning never needs a code version. Every field
  // must be > 0 (validated in Settings); tier3Threshold must be
  // greater than tier2Threshold. Resolved with defaults by
  // resolveLoyaltySettings() in lib/loyalty.ts.
  pointsRedeemValue: number;  // MMK per point, default 10
  tier2Threshold: number;     // peak spend, default 500000
  tier3Threshold: number;     // peak spend, default 2000000
  tier1Multiplier: number;    // earn multiplier, default 1
  tier2Multiplier: number;    // earn multiplier, default 1.5
  tier3Multiplier: number;    // earn multiplier, default 2
  // Pricing
  globalMarkupPct: number;
  taxPct: number;
  taxEnabled: boolean;
  barcodeEnabled: boolean;   // show/require barcode in inventory
  cloudShopId: string;       // Supabase shop_id (uuid) of the bound shop ('' = never bound)
  uid?: string;
  updatedAt?: number;
}

export class PosDatabase extends Dexie {
  products!: Table<Product>;
  sales!: Table<Sale>;
  customers!: Table<Customer>;
  vouchers!: Table<InventoryVoucher>;
  users!: Table<User>;
  syncLogs!: Table<SyncLog>;
  expenses!: Table<Expense>;
  authSessions!: Table<AuthSession>;
  credits!: Table<Credit>;
  creditPayments!: Table<CreditPayment>;
  settings!: Table<AppSettings>;
  priceLogs!: Table<PriceLog>;
  suppliers!: Table<Supplier>;
  purchaseOrders!: Table<PurchaseOrder>;
  cashSessions!: Table<CashSession>;
  assets!: Table<Asset>;
  assetRepairs!: Table<AssetRepair>;
  diningTables!: Table<DiningTable>;
  quotations!: Table<Quotation>;
  feePlans!: Table<FeePlan>;
  students!: Table<Student>;
  feeBills!: Table<FeeBill>;
  feePayments!: Table<FeePayment>;
  courses!: Table<Course>;
  courseBatches!: Table<CourseBatch>;
  enrollments!: Table<Enrollment>;
  syncQueue!: Table<SyncQueueEntry>;
  cashMovements!: Table<CashMovement>;
  stockLogs!: Table<StockLog>;
  stockTakes!: Table<StockTake>;
  stockTakeLines!: Table<StockTakeLine>;

  constructor() {
    // Renamed in v2.1; pre-2.1 data is copied once at boot (see
    // lib/migrate-db.ts and the AppLayout gate).
    super('STShopMx');

    this.version(3).stores({
      products: '++id, barcode, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
    });

    this.version(4).stores({
      products: '++id, barcode, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt',
    }).upgrade(tx => {
      return tx.table('sales').toCollection().modify((sale: Sale) => {
        if (sale.pointsRedeemed === undefined) sale.pointsRedeemed = 0;
      });
    });

    // Version 5 — KPay, Credits, Settings
    this.version(5).stores({
      products: '++id, barcode, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
    })

    this.version(6).stores({
      products: '++id, barcode, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
    });

    this.version(7).stores({
      products: '++id, barcode, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
      suppliers: '++id, name, createdAt',
      purchaseOrders: '++id, supplierId, status, createdAt',
      cashSessions: '++id, openedAt, closedAt',
    });

    this.version(8).stores({
      products: '++id, barcode, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
      suppliers: '++id, name, createdAt',
      purchaseOrders: '++id, supplierId, status, createdAt',
      cashSessions: '++id, openedAt, closedAt',
      assets: '++id, category, condition, createdAt',
      assetRepairs: '++id, assetId, createdAt',
    });

    this.version(9).stores({
      products: '++id, barcode, sku, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
      suppliers: '++id, name, createdAt',
      purchaseOrders: '++id, supplierId, status, createdAt',
      cashSessions: '++id, openedAt, closedAt',
      assets: '++id, category, condition, createdAt',
      assetRepairs: '++id, assetId, createdAt',
      diningTables: '++id, name, active',
      quotations: '++id, quoteNo, status, createdAt, customerId',
    });

    // Version 10 — v2.4 school modules: seven new tables. All 19
    // existing stores redeclared verbatim from version 9 above.
    this.version(10).stores({
      products: '++id, barcode, sku, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
      suppliers: '++id, name, createdAt',
      purchaseOrders: '++id, supplierId, status, createdAt',
      cashSessions: '++id, openedAt, closedAt',
      assets: '++id, category, condition, createdAt',
      assetRepairs: '++id, assetId, createdAt',
      diningTables: '++id, name, active',
      quotations: '++id, quoteNo, status, createdAt, customerId',
      feePlans: '++id, grade, active',
      students: '++id, studentId, grade, guardianPhone, name',
      feeBills: '++id, studentId, status, dueDate, createdAt',
      feePayments: '++id, billId, enrollmentId, createdAt',
      courses: '++id, name, active',
      courseBatches: '++id, courseId, startDate, active',
      enrollments: '++id, batchId, studentId, customerId, status, createdAt',
    });

    // Version 11 — v2.5 Firebase sync: one new table (syncQueue) and
    // one new index (users.staffId). All other 26 store strings are
    // byte-identical to version 10. No upgrade() function: the new
    // table starts empty and the index builds itself. uid/updatedAt
    // are schemaless payload fields, not indexes. The authSessions
    // store string is intentionally unchanged (its rows now carry
    // staffId/shopUid as schemaless payload; loginAt stays indexed).
    this.version(11).stores({
      products: '++id, barcode, sku, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role, staffId',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
      suppliers: '++id, name, createdAt',
      purchaseOrders: '++id, supplierId, status, createdAt',
      cashSessions: '++id, openedAt, closedAt',
      assets: '++id, category, condition, createdAt',
      assetRepairs: '++id, assetId, createdAt',
      diningTables: '++id, name, active',
      quotations: '++id, quoteNo, status, createdAt, customerId',
      feePlans: '++id, grade, active',
      students: '++id, studentId, grade, guardianPhone, name',
      feeBills: '++id, studentId, status, dueDate, createdAt',
      feePayments: '++id, billId, enrollmentId, createdAt',
      courses: '++id, name, active',
      courseBatches: '++id, courseId, startDate, active',
      enrollments: '++id, batchId, studentId, customerId, status, createdAt',
      syncQueue: '++id, table, uid, createdAt',
    });

    // Version 12 — v2.7 refund integration: two new tables
    // (cashMovements, stockLogs). All 27 version-11 store strings
    // are redeclared byte-identical. No upgrade() function: the new
    // tables start empty and no existing row is transformed. The
    // typed-but-schemaless field additions (Sale refund fields,
    // Credit.returnedItems, CreditPayment.method) need no version
    // change on their own. The refund design doc's v11 references
    // are STALE: the Firebase phase (v2.5) took version 11.
    this.version(12).stores({
      products: '++id, barcode, sku, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role, staffId',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
      suppliers: '++id, name, createdAt',
      purchaseOrders: '++id, supplierId, status, createdAt',
      cashSessions: '++id, openedAt, closedAt',
      assets: '++id, category, condition, createdAt',
      assetRepairs: '++id, assetId, createdAt',
      diningTables: '++id, name, active',
      quotations: '++id, quoteNo, status, createdAt, customerId',
      feePlans: '++id, grade, active',
      students: '++id, studentId, grade, guardianPhone, name',
      feeBills: '++id, studentId, status, dueDate, createdAt',
      feePayments: '++id, billId, enrollmentId, createdAt',
      courses: '++id, name, active',
      courseBatches: '++id, courseId, startDate, active',
      enrollments: '++id, batchId, studentId, customerId, status, createdAt',
      syncQueue: '++id, table, uid, createdAt',
      cashMovements: '++id, sessionId, type, createdAt',
      stockLogs: '++id, productId, createdAt',
    });

    // Version 13 — v2.8 stock-take: two new tables
    // (stockTakes, stockTakeLines). All 29 version-12 store
    // strings are redeclared byte-identical. No upgrade()
    // function: the new tables start empty and no existing row
    // is transformed.
    this.version(13).stores({
      products: '++id, barcode, sku, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role, staffId',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
      suppliers: '++id, name, createdAt',
      purchaseOrders: '++id, supplierId, status, createdAt',
      cashSessions: '++id, openedAt, closedAt',
      assets: '++id, category, condition, createdAt',
      assetRepairs: '++id, assetId, createdAt',
      diningTables: '++id, name, active',
      quotations: '++id, quoteNo, status, createdAt, customerId',
      feePlans: '++id, grade, active',
      students: '++id, studentId, grade, guardianPhone, name',
      feeBills: '++id, studentId, status, dueDate, createdAt',
      feePayments: '++id, billId, enrollmentId, createdAt',
      courses: '++id, name, active',
      courseBatches: '++id, courseId, startDate, active',
      enrollments: '++id, batchId, studentId, customerId, status, createdAt',
      syncQueue: '++id, table, uid, createdAt',
      cashMovements: '++id, sessionId, type, createdAt',
      stockLogs: '++id, productId, createdAt',
      stockTakes: '++id, takeNo, status, startedAt, createdAt',
      stockTakeLines: '++id, takeId, productId, createdAt',
    });

    // Version 14 — v3.2 expense payment method (DQ-9). All 31
    // version-13 store strings are redeclared byte-identical
    // EXCEPT the expenses index, which gains 'method'. No
    // upgrade() function: existing expense rows carry no method
    // and are treated as cash by every reader.
    this.version(14).stores({
      products: '++id, barcode, sku, name, category, updatedAt',
      sales: '++id, createdAt, synced, customerId',
      customers: '++id, customerId, phone, name',
      vouchers: '++id, voucherNo, createdAt',
      users: '++id, username, role, staffId',
      syncLogs: '++id, lastSync',
      expenses: '++id, category, date, createdAt, method',
      authSessions: '++id, userId, loginAt, username',
      credits: '++id, customerId, status, createdAt',
      creditPayments: '++id, creditId, createdAt',
      settings: '++id',
      priceLogs: '++id, productId, createdAt',
      suppliers: '++id, name, createdAt',
      purchaseOrders: '++id, supplierId, status, createdAt',
      cashSessions: '++id, openedAt, closedAt',
      assets: '++id, category, condition, createdAt',
      assetRepairs: '++id, assetId, createdAt',
      diningTables: '++id, name, active',
      quotations: '++id, quoteNo, status, createdAt, customerId',
      feePlans: '++id, grade, active',
      students: '++id, studentId, grade, guardianPhone, name',
      feeBills: '++id, studentId, status, dueDate, createdAt',
      feePayments: '++id, billId, enrollmentId, createdAt',
      courses: '++id, name, active',
      courseBatches: '++id, courseId, startDate, active',
      enrollments: '++id, batchId, studentId, customerId, status, createdAt',
      syncQueue: '++id, table, uid, createdAt',
      cashMovements: '++id, sessionId, type, createdAt',
      stockLogs: '++id, productId, createdAt',
      stockTakes: '++id, takeNo, status, startedAt, createdAt',
      stockTakeLines: '++id, takeId, productId, createdAt',
    });
  }
}

export const db: PosDatabase = new PosDatabase(); // v2.5: sync outbox hooks follow

// ── Sync outbox hooks (v2.5, section 5.5) ──
// Every write to a synced table (except the staff mirror, whose writes
// go through the one optimistic path in lib/sync.ts) appends an outbox
// entry. Hooks never throw and never block the primary write: the
// entry is written outside the app's transaction scope, and if the
// primary transaction rolls back the pusher re-reads the row (or finds
// it gone) and the entry is harmless. Download-path writes set
// syncHookState.suppressed so remote rows never re-queue.
export const syncHookState = { suppressed: false };
export const SYNC_HOOK_TABLES: string[] = ['products', 'sales', 'customers', 'vouchers', 'expenses', 'credits', 'creditPayments', 'settings', 'priceLogs', 'suppliers', 'purchaseOrders', 'cashSessions', 'assets', 'assetRepairs', 'diningTables', 'quotations', 'feePlans', 'students', 'feeBills', 'feePayments', 'courses', 'courseBatches', 'enrollments', 'stockTakes', 'stockTakeLines', 'cashMovements', 'stockLogs'];
let syncUidCounter = 0;
export function newSyncUid(): string {
  try {
    const c = (globalThis as any).crypto;
    if (c && typeof c.randomUUID === 'function') return c.randomUUID();
    // Web Crypto UUID v4 via getRandomValues when randomUUID is
    // unavailable: same entropy class, RFC 4122 layout.
    if (c && typeof c.getRandomValues === 'function') {
      const b = new Uint8Array(16);
      c.getRandomValues(b);
      b[6] = (b[6] & 0x0f) | 0x40;
      b[8] = (b[8] & 0x3f) | 0x80;
      const h = Array.from(b, x => x.toString(16).padStart(2, '0')).join('');
      return h.slice(0, 8) + '-' + h.slice(8, 12) + '-' + h.slice(12, 16) + '-' + h.slice(16, 20) + '-' + h.slice(20);
    }
  } catch { /* fall through */ }
  // Last resort (no Web Crypto at all): Date.now plus a monotonic
  // module counter plus performance.now — never bare Math.random
  // as the only entropy, so same-millisecond calls stay unique.
  syncUidCounter += 1;
  const perf = (typeof performance !== 'undefined' && typeof performance.now === 'function') ? Math.floor(performance.now() * 1000) : 0;
  return 'uid_' + Date.now().toString(36) + '_' + syncUidCounter.toString(36) + '_' + perf.toString(36);
}
function enqueueHookEntry(table: string, uid: string, op: 'upsert' | 'delete'): void {
  if (syncHookState.suppressed) return;
  try {
    void Dexie.ignoreTransaction(() => db.syncQueue.add({ table, uid, op, createdAt: Date.now(), attempts: 0 }).catch(() => undefined));
  } catch { /* never break the primary write */ }
}
function hookUidFor(table: string, obj: Record<string, unknown>): string {
  if (table === 'settings') return 'settings';
  if (typeof obj.uid === 'string' && obj.uid) return obj.uid;
  const uid = newSyncUid();
  obj.uid = uid;
  return uid;
}
function installSyncHooks(): void {
  for (const table of SYNC_HOOK_TABLES) {
    const t = (db as unknown as Record<string, Table<any>>)[table];
    if (!t) continue;
    t.hook('creating', (_primKey: any, obj: any) => {
      try {
        const row = obj as Record<string, unknown>;
        const uid = hookUidFor(table, row);
        if (row.updatedAt == null) row.updatedAt = Date.now();
        enqueueHookEntry(table, uid, 'upsert');
      } catch { /* never break the primary write */ }
    });
    t.hook('updating', (mods: any, _primKey: any, obj: any) => {
      try {
        if (syncHookState.suppressed) return;
        const m = mods as Record<string, unknown>;
        const row = obj as Record<string, unknown>;
        let uid: string | null = null;
        if (typeof row.uid === 'string' && row.uid) uid = row.uid;
        else if (table === 'settings') uid = 'settings';
        if (uid) {
          if (m.updatedAt == null) m.updatedAt = Date.now();
          enqueueHookEntry(table, uid, 'upsert');
        } else {
          const fresh = newSyncUid();
          m.uid = fresh;
          if (m.updatedAt == null) m.updatedAt = Date.now();
          enqueueHookEntry(table, fresh, 'upsert');
        }
      } catch { /* never break the primary write */ }
    });
    t.hook('deleting', (_primKey: any, obj: any) => {
      try {
        if (syncHookState.suppressed) return;
        const row = obj as Record<string, unknown>;
        const uid = table === 'settings' ? 'settings' : (typeof row.uid === 'string' && row.uid ? row.uid : null);
        if (uid) enqueueHookEntry(table, uid, 'delete');
      } catch { /* never break the primary write */ }
    });
  }
}
installSyncHooks();

// Staff-session helpers (v2.5, section 3.4). The session row keeps
// ONLY staffId + shopUid + loginAt; username/role/permissions are read
// LIVE from the staff mirror row, never snapshotted here. The old
// unsalted-hash login helpers are deleted with the local PIN login.
export async function getActiveSession(): Promise<AuthSession | undefined> {
  return db.authSessions.orderBy('loginAt').last();
}

// Active cash session id (v2.7, M2 repair): the first row without
// closedAt in NEWEST-first order — orderBy('openedAt').reverse(),
// the SAME query as app/cash/page.tsx (sessions list + the
// activeSession find). toArray() was oldest-first and could pick
// a stale unclosed session. Read OUTSIDE any write transaction,
// at write time. Returns undefined when no session is open;
// callers must store undefined (unassigned), never backfill.
export async function getActiveCashSessionId(): Promise<number | undefined> {
  const sessions = await db.cashSessions.orderBy('openedAt').reverse().toArray();
  return sessions.find(s => !s.closedAt)?.id;
}

export async function saveStaffSession(staffId: string, shopUid: string): Promise<AuthSession> {
  await db.authSessions.clear();
  const id = await db.authSessions.add({ staffId, shopUid, loginAt: Date.now() });
  return (await db.authSessions.get(id)) as AuthSession;
}

export async function clearStaffSessions(): Promise<void> {
  await db.authSessions.clear();
}

export async function logout(): Promise<void> {
  await db.authSessions.clear();
}

export async function getSettings(): Promise<AppSettings> {
  const s = await db.settings.toCollection().first();
  return s ? { ...DEFAULT_SETTINGS, ...s } : { ...DEFAULT_SETTINGS };
}

export const DEFAULT_SETTINGS: AppSettings = {
  shopId: 'SHOP001',
  shopName: 'My Shop',
  shopAddress: '',
  shopPhone: '',
  shopLogo: '',
  shopLogoUrl: '',
  cloudShopId: '',
  kpayPhone: '',
  kpayName: '',
  kpayQrImage: '',
  kpayQrImageUrl: '',
  paperSize: '80mm',
  showPrintPreview: true,
  receiptFooter: 'ကျေးဇူးတင်ပါသည်',
  printCopies: 1,
  printHeaderLine: '',
  autoPrintReceipt: false,
  printConnection: 'dialog',
  kitchenPrinter: 'same',
  reportPaperSize: 'a4',
  btServiceUuid: '000018f0-0000-1000-8000-00805f9b34fb',
  btWriteUuid: '00002af1-0000-1000-8000-00805f9b34fb',
  btNotifyUuid: '00002af0-0000-1000-8000-00805f9b34fb',
  pointsPerAmount: 1000,
  pointsRedeemValue: 10,
  tier2Threshold: 500000,
  tier3Threshold: 2000000,
  tier1Multiplier: 1,
  tier2Multiplier: 1.5,
  tier3Multiplier: 2,
  globalMarkupPct: 30,
  taxPct: 0,
  taxEnabled: false,
  barcodeEnabled: true,
  // New shops start Core-only; existing shops are auto-detected once
  // in the AppLayout gate (lib/modules.ts). Must match the inline
  // all-false literal there; db.ts must NOT import lib/modules.ts.
  modules: { service: false, units: false, recipe: false, tables: false, expiry: false, fees: false, courses: false, loyalty: false, stocktake: false },
  // Break-even fixed cost (v3.5): 0 = not entered.
  monthlyFixedCost: 0,
};

export async function saveSettings(updates: Partial<AppSettings>): Promise<void> {
  const existing = await db.settings.toCollection().first();
  if (existing?.id) {
    await db.settings.update(existing.id, updates);
  } else {
    await db.settings.add({ ...DEFAULT_SETTINGS, ...updates });
  }
}