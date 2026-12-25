import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import * as c from './core.js';
import { withUser } from './store.js';

const item = z.object({ id: z.string(), name: z.string(), qty: z.number(), price: z.number(), restaurantId: z.string() });
const cart = { items: z.array(item), total: z.number() };
const order = { id: z.string(), status: z.string(), ...cart };
const dish = z.object({ id: z.string(), name: z.string(), price: z.number(), spice_level: z.number(), veg_type: z.string(), allergens: z.array(z.string()), eta: z.number() });
const restaurant = z.object({ id: z.string(), name: z.string(), cuisine: z.string(), rating: z.number(), dishes: z.array(dish) });

function safeMenu(user, r, f = {}) {
  return [...c.dishes.values()]
    .filter(d => d.restaurant_id === r.id && !c.violation(user, d))
    .map(d => ({ ...d, eta: c.eta(user, r, d.prep_minutes) }))
    .filter(d => d.price <= (f.max_price ?? Infinity) && d.eta <= (f.max_eta ?? Infinity) && d.spice_level >= (f.min_spice ?? 1)
      && (!f.veg || d.veg_type === 'veg') && (!f.query || d.name.toLowerCase().includes(f.query.toLowerCase())));
}

export function buildServer(userId) {
  const server = new McpServer({ name: 'twiggy', version: '0.1.0' });
  const tool = (name, description, inputSchema, outputSchema, op) =>
    server.registerTool(name, { description, inputSchema, outputSchema }, async args => {
      try {
        const raw = await withUser(userId, user => op(user, args));
        const out = z.object(outputSchema).parse(raw); // drops fields not in the schema
        return { content: [{ type: 'text', text: JSON.stringify(out) }], structuredContent: out };
      } catch (e) {
        return { content: [{ type: 'text', text: e.message }], isError: true };
      }
    });

  tool('search_restaurants', ''Search open restaurants and their available dishes. Use max_price for the maximum dish price, min_spice for minimum spice level (1=mild, higher=spicier), veg for vegetarian preference, min_rating for minimum restaurant rating, and max_eta for maximum delivery time. Use cuisine only when explicitly specified. Use query only for matching dish names, NOT for spice preferences.'',
    { cuisine: z.string().optional(), query: z.string().optional(), veg: z.boolean().optional(), max_price: z.number().optional(),
      min_rating: z.number().optional(), max_eta: z.number().optional(), min_spice: z.number().optional() },
    { restaurants: z.array(restaurant) },
    (u, f) => ({ restaurants: [...c.restaurants.values()]
      .filter(r => r.is_open && r.city === u.city && r.rating >= (f.min_rating ?? 0) && (!f.cuisine || r.cuisine.toLowerCase() === f.cuisine.toLowerCase()))
      .sort((a, b) => b.rating - a.rating)
      .map(r => ({ ...r, dishes: safeMenu(u, r, f).slice(0, 3) }))
      .filter(r => r.dishes.length).slice(0, 8) }));
  tool('get_menu', 'Menu of one restaurant, limited to dishes safe for you.', { restaurant_id: z.string() },
    { is_open: z.boolean(), dishes: z.array(dish) }, (u, a) => {
      const r = c.restaurants.get(a.restaurant_id);
      if (!r) throw new Error('unknown restaurant');
      return { is_open: r.is_open, dishes: safeMenu(u, r) };
    });
  tool('add_to_cart', 'Set the quantity of a dish in the cart. This replaces the quantity; 0 removes the dish.',
    { dish_id: z.string(), quantity: z.number().int().min(0).max(50) }, cart, (u, a) => c.setItem(u, a.dish_id, a.quantity));
  tool('view_cart', 'Current cart.', {}, cart, u => c.viewCart(u));
  tool('preview_order', 'Preview the cart. Show it to the user and wait for a yes before place_order.', {},
    { confirmationId: z.string(), needsLargeOrderConfirm: z.boolean(), overBudget: z.boolean(), ...cart }, u => c.previewOrder(u));
  tool('place_order', 'Place the previewed order, only after the user says yes. Set confirm_large_order only if the user separately approved a total above ₹2,000.',
    { confirmation_id: z.string(), confirm_large_order: z.boolean().optional() }, order,
    (u, a) => c.placeOrder(u, a.confirmation_id, { confirmLarge: a.confirm_large_order === true }));
  tool('track_order', 'Status of your order.', { order_id: z.string() }, order, (u, a) => c.trackOrder(u, a.order_id));
  tool('cancel_order', 'Cancel an order that is not yet being prepared.', { order_id: z.string() }, order, (u, a) => c.cancelOrder(u, a.order_id));
  return server;
}
