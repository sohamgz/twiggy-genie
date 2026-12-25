import test from 'node:test';
import assert from 'node:assert/strict';
import * as c from '../src/core.js';

const user = id => ({ id, diet: 'veg', allergens: ['peanut'], city: 'Bengaluru', budget: 500, lat: 12.97, lng: 77.59 });
const safe = u => c.searchDishes(u)[0];

test('search never returns unsafe dishes', () => {
  const u = user('a');
  for (const d of c.searchDishes(u)) assert.equal(c.violation(u, d), null);
});
test('unsafe dish cannot be added', () => {
  const u = user('b'), bad = [...c.dishes.values()].find(d => d.allergens.includes('peanut'));
  assert.throws(() => c.setItem(u, bad.id, 1));
});
test('confirmation is per user, single use, expiring, bound to the cart', () => {
  const u = user('c'), d = safe(u);
  c.setItem(u, d.id, 1);
  let p = c.previewOrder(u);
  assert.throws(() => c.placeOrder(user('x'), p.confirmationId), /invalid/);
  assert.throws(() => c.placeOrder(u, p.confirmationId, {}, Date.now() + 6e5), /expired/);
  c.setItem(u, d.id, 2);
  assert.throws(() => c.placeOrder(u, p.confirmationId), /changed/);
  p = c.previewOrder(u);
  assert.equal(c.placeOrder(u, p.confirmationId).status, 'PLACED');
  assert.throws(() => c.placeOrder(u, p.confirmationId), /invalid/);
});
test('large orders need a second confirmation', () => {
  const u = user('d');
  c.setItem(u, safe(u).id, 50);
  assert.throws(() => c.placeOrder(u, c.previewOrder(u).confirmationId), /2,000/);
});
