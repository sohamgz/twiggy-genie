import test from 'node:test';
import assert from 'node:assert/strict';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { buildServer } from '../src/mcp.js';
import { createUser, findUser } from '../src/store.js';

test('order flow through a real MCP client', async () => {
  const token = await createUser({ diet: 'veg', allergens: ['peanut'], city: 'Pune', budget: 500 });
  const [a, b] = InMemoryTransport.createLinkedPair();
  await buildServer(await findUser(token)).connect(b);
  const client = new Client({ name: 'test', version: '1' });
  await client.connect(a);
  assert.equal((await client.listTools()).tools.length, 8);
  const call = async (name, args = {}) => {
    const r = await client.callTool({ name, arguments: args });
    assert.ok(!r.isError, r.content[0].text);
    return r.structuredContent;
  };
  const found = await call('search_restaurants');
  await call('get_menu', { restaurant_id: found.restaurants[0].id });
  await call('add_to_cart', { dish_id: found.restaurants[0].dishes[0].id, quantity: 1 });
  await call('view_cart');
  const p = await call('preview_order');
  const o = await call('place_order', { confirmation_id: p.confirmationId });
  assert.equal((await call('track_order', { order_id: o.id })).status, 'PLACED');
  assert.equal((await call('cancel_order', { order_id: o.id })).status, 'CANCELLED');
});
