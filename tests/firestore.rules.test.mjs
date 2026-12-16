// Firestore rules tests for firestore.rules.
//
// Run (needs Java for the Firestore emulator + dev deps):
//   npm i -D @firebase/rules-unit-testing firebase
//   npx firebase emulators:exec --only firestore \
//     "node --test tests/firestore.rules.test.mjs"
//
// If @firebase/rules-unit-testing is not installed the suite skips
// with a message instead of failing, so `node --test` stays green
// on machines without the emulator toolchain. Skipped != verified:
// run it for real before deploying rules.
import { readFileSync } from 'node:fs';
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';

let testing = null;
try {
  testing = await import('@firebase/rules-unit-testing');
} catch {
  testing = null;
}

const SHOP = 'shop-uid-1';
const OTHER = 'shop-uid-2';
const now = Date.now();

const staffDoc = (over = {}) => ({
  staffId: 'staff_aung',
  username: 'aung',
  role: 'cashier',
  permissions: ['pos'],
  pinSalt: 'c2FsdA==',
  pinHash: 'aGFzaA==',
  pinKdf: 'pbkdf2-sha256',
  pinIterations: 100000,
  active: true,
  createdAt: now,
  updatedAt: now,
  uid: 'staff_aung',
  ...over,
});

const saleDoc = (over = {}) => ({
  uid: 'sale-1',
  updatedAt: now,
  total: 15000,
  items: [],
  ...over,
});

if (!testing) {
  test('firestore rules (skipped: @firebase/rules-unit-testing not installed)', { skip: true }, () => {});
} else {
  const { initializeTestEnvironment, assertSucceeds, assertFails } = testing;
  const { doc, setDoc, getDoc, deleteDoc, collection, getDocs } = await import('firebase/firestore');
  let env;

  before(async () => {
    env = await initializeTestEnvironment({
      projectId: 'st-shopmx-rules-test',
      firestore: { rules: readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8') },
    });
  });
  after(async () => { await env.cleanup(); });

  const shopDb = () => env.authenticatedContext(SHOP).firestore();
  const otherDb = () => env.authenticatedContext(OTHER).firestore();
  const anonDb = () => env.unauthenticatedContext().firestore();

  test('shop can create its shop doc with the ensureShopDoc shape', async () => {
    const { serverTimestamp } = await import('firebase/firestore');
    await assertSucceeds(setDoc(doc(shopDb(), 'shops', SHOP), {
      ownerUid: SHOP, shopName: 'Test', email: 'a@b.c', plan: 'free',
      createdAt: serverTimestamp(), updatedAt: serverTimestamp(),
    }));
  });

  test('shop cannot escalate plan or delete shop doc', async () => {
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP), {
      ownerUid: SHOP, shopName: 'Test', email: 'a@b.c', plan: 'pro',
      createdAt: new Date(), updatedAt: new Date(),
    }, { merge: true }));
    await assertFails(deleteDoc(doc(shopDb(), 'shops', SHOP)));
  });

  test('cross-shop and anonymous access denied', async () => {
    await assertFails(getDoc(doc(otherDb(), 'shops', SHOP)));
    await assertFails(getDocs(collection(otherDb(), 'shops', SHOP, 'sales')));
    await assertFails(getDoc(doc(anonDb(), 'shops', SHOP, 'sales', 'sale-1')));
  });

  test('valid business + staff + settings writes succeed', async () => {
    await assertSucceeds(setDoc(doc(shopDb(), 'shops', SHOP, 'sales', 'sale-1'), saleDoc()));
    await assertSucceeds(setDoc(doc(shopDb(), 'shops', SHOP, 'staff', 'staff_aung'), staffDoc()));
    await assertSucceeds(setDoc(doc(shopDb(), 'shops', SHOP, 'meta', 'settings'),
      { uid: 'settings', updatedAt: now, shopName: 'Test' }));
  });

  test('arbitrary collection, subcollection, wrong meta doc denied', async () => {
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'evil', 'x'), saleDoc({ uid: 'x' })));
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'sales', 'sale-1', 'sub', 'y'), saleDoc({ uid: 'y' })));
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'meta', 'other'),
      { uid: 'other', updatedAt: now }));
  });

  test('payload shape attacks denied', async () => {
    // uid/doc-id mismatch, far-future updatedAt (LWW poison),
    // stripped base64 field, plaintext pin field.
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'sales', 'sale-2'), saleDoc({ uid: 'nope' })));
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'sales', 'sale-1'),
      saleDoc({ updatedAt: now + 365 * 24 * 3600 * 1000 })));
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'products', 'p1'),
      { uid: 'p1', updatedAt: now, imageBase64: 'AAAA' }));
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'staff', 'staff_aung'),
      staffDoc({ pin: '12345678' })));
  });

  test('staff shape attacks denied', async () => {
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'staff', 'staff_aung'),
      staffDoc({ role: 'superadmin' })));
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'staff', 'staff_aung'),
      staffDoc({ permissions: ['pos', 'everything'] })));
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'staff', 'staff_aung'),
      staffDoc({ pinIterations: 1 })));
    await assertFails(setDoc(doc(shopDb(), 'shops', SHOP, 'staff', 'aung'),
      staffDoc({ staffId: 'aung', uid: 'aung' })));
  });

  test('settings delete denied, business/staff delete allowed', async () => {
    await assertFails(deleteDoc(doc(shopDb(), 'shops', SHOP, 'meta', 'settings')));
    await assertSucceeds(deleteDoc(doc(shopDb(), 'shops', SHOP, 'sales', 'sale-1')));
    await assertSucceeds(deleteDoc(doc(shopDb(), 'shops', SHOP, 'staff', 'staff_aung')));
  });

  test('sanity: rules file loaded', () => { assert.ok(env); });
}
