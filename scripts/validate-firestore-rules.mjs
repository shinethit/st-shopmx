// Static sanity checks for firestore.rules vs the sync engine.
// No emulator needed: node scripts/validate-firestore-rules.mjs
// Fails (exit 1) if the rules allowlist drifts from SYNC_TABLES in
// lib/sync.ts, if a wildcard write sneaks back in, or if the
// deny-by-default tail disappears. This is NOT a substitute for
// emulator tests (tests/firestore.rules.test.mjs).
import { readFileSync } from 'node:fs';

const rules = readFileSync(new URL('../firestore.rules', import.meta.url), 'utf8');
const sync = readFileSync(new URL('../lib/sync.ts', import.meta.url), 'utf8');

let failed = 0;
const check = (name, ok) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}`);
  if (!ok) failed++;
};

// SYNC_TABLES from lib/sync.ts
const m = sync.match(/SYNC_TABLES[^=]*=\s*\[([^\]]+)\]/);
const tables = [...m[1].matchAll(/'([A-Za-z]+)'/g)].map(x => x[1]);
check(`SYNC_TABLES parsed (${tables.length} tables)`, tables.length === 24);
for (const t of tables) check(`rules allowlist contains '${t}'`, rules.includes(`'${t}'`));

check('no wildcard subcollection write', !rules.includes('{sub=**}'));
check('no blanket allow read, write', !/allow read, write: if isShop/.test(rules));
check('deny-by-default tail present', /match \/\{document=\*\*\} \{\s*allow read, write: if false;/.test(rules));
check('shop doc delete denied', rules.includes('allow delete: if false'));
check('staff collection matched explicitly', rules.includes('/staff/{docId}'));
check('meta/settings matched explicitly', rules.includes('/meta/{docId}'));
check('balanced braces', (rules.match(/\{/g) || []).length === (rules.match(/\}/g) || []).length);

process.exit(failed ? 1 : 0);
