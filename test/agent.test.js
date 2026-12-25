import test from 'node:test';
import assert from 'node:assert/strict';
import { gate, runAgent } from '../src/agent.js';
import { signUp, logIn, findUser } from '../src/store.js';

test('order needs an earlier preview and a yes', () => {
  const args = { confirmation_id: 'abc', confirm_large_order: true };
  assert.equal(gate(args, [], 'yes'), null);
  assert.equal(gate(args, ['abc'], 'make it two'), null);
  assert.equal(gate(args, ['abc'], 'yes').confirm_large_order, false);
});
test('sign up, log in, run the agent with a stub model', async () => {
  await signUp('a@b.co', 'password1', { diet: 'veg', allergens: [], city: 'Pune', budget: 500, address: 'Baner' });
  assert.equal(await logIn('a@b.co', 'wrong-pass'), null);
  const id = await findUser(await logIn('a@b.co', 'password1'));
  const replies = [{ role: 'model', parts: [{ functionCall: { name: 'view_cart', args: {} } }] }, { role: 'model', parts: [{ text: 'done' }] }];
  const events = [];
  await runAgent(id, [], 'hi', e => events.push(e.type), async () => replies.shift());
  assert.deepEqual(events, ['tool', 'text', 'cart', 'done']);
});
