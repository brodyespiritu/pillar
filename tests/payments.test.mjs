// Payments' keypad and charge (Pillar/src/lib/payments.js): what each key does to the amount, how it
// reads, and that nothing is charged while Stripe isn't connected.
import assert from 'node:assert';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const PILLAR = path.resolve(import.meta.dirname, '..');
const pay = await import(pathToFileURL(path.join(PILLAR, 'src/lib/payments.js')).href);

let ok = 0; const t = async (n, f) => { await f(); ok++; console.log('  ✓', n); };
const type = keys => keys.reduce((e, k) => pay.pressKey(e, k), '');

console.log('\n── the keypad ──');

await t('figures add on, and delete takes the last one off', () => {
  assert.strictEqual(type(['2', '5']), '25');
  assert.strictEqual(type(['2', '5', 'back']), '2');
  assert.strictEqual(type(['back']), '');
});

await t('a point once, starting "0." when first, and two figures of cents at most', () => {
  assert.strictEqual(type(['.']), '0.');
  assert.strictEqual(type(['1', '2', '.', '5', '.']), '12.5');
  assert.strictEqual(type(['1', '2', '.', '5', '0', '9']), '12.50');
});

await t('no leading zeros', () => {
  assert.strictEqual(type(['0', '0']), '0');
  assert.strictEqual(type(['0', '7']), '7');
  assert.strictEqual(type(['0', '.', '0', '5']), '0.05');
});

await t('nothing past $10,000', () => {
  assert.strictEqual(type(['1', '0', '0', '0', '0']), '10000');
  assert.strictEqual(type(['1', '0', '0', '0', '0', '0']), '10000');
  assert.strictEqual(type(['1', '0', '0', '0', '0', '.', '5']), '10000.');
});

await t('the amount in cents, and as it reads', () => {
  assert.strictEqual(pay.centsOf(''), 0);
  assert.strictEqual(pay.centsOf('12.5'), 1250);
  assert.strictEqual(pay.centsOf('0.07'), 7);
  assert.strictEqual(pay.shownAmount(''), '$0');
  assert.strictEqual(pay.shownAmount('1250.5'), '$1,250.5');
  assert.strictEqual(pay.shownAmount('25.'), '$25.');
  assert.strictEqual(pay.dollars(2500), '$25.00');
  assert.strictEqual(pay.dollars(125050), '$1,250.50');
});

console.log('\n── charging ──');

await t('not connected: nothing is charged, and it says so', async () => {
  assert.strictEqual(pay.connected(), false);
  assert.deepStrictEqual(await pay.charge({ cents: 2500, purpose: 'dinner', name: 'Ann Bell' }), { status: 'unavailable' });
});

await t('an amount that makes no sense is refused before anything else', async () => {
  for (const cents of [0, -5, 12.5, pay.MAX_CENTS + 1, undefined]) {
    assert.strictEqual((await pay.charge({ cents })).status, 'failed');
  }
});

console.log(`\n${ok} checks passed`);
