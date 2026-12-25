// Domain rules. MCP tools and the web agent must go through these functions.
// State is in memory: swap the Maps for Postgres before deploying serverless.
import { readFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';

const load = f => JSON.parse(readFileSync(new URL(`../data/${f}.json`, import.meta.url)));
// Descriptions are dropped at load, so injected text can never reach the model.
export const restaurants = new Map(load('restaurants').map(({ description, ...r }) => [r.id, r]));
export const dishes = new Map(load('dishes').map(d => [d.id, d]));
const carts = new Map(), confirmations = new Map(), orders = new Map();
const fail = msg => { throw new Error(msg); };

export function violation(user, dish) {
  const hit = dish.allergens.filter(a => user.allergens.includes(a));
  if (hit.length) return `contains allergen: ${hit.join(', ')}`;
  if (user.diet === 'veg' && dish.veg_type !== 'veg') return 'not vegetarian';
  if (user.diet === 'jain' && !(dish.veg_type === 'veg' && dish.jain_friendly)) return 'not Jain';
  if (user.diet === 'eggetarian' && dish.veg_type === 'nonveg') return 'not eggetarian';
  return null;
}

// Straight-line distance at 20 km/h (3 min per km), plus prep time.
export function eta(user, r, prep) {
  const rad = x => x * Math.PI / 180;
  const h = Math.sin(rad(r.lat - user.lat) / 2) ** 2 +
    Math.cos(rad(user.lat)) * Math.cos(rad(r.lat)) * Math.sin(rad(r.lng - user.lng) / 2) ** 2;
  return Math.ceil(prep + 12742 * Math.asin(Math.sqrt(h)) * 3);
}

export function searchDishes(user, { cuisine, maxPrice, minRating = 0, maxEta, minSpice = 1, query } = {}) {
  const out = [];
  for (const d of dishes.values()) {
    const r = restaurants.get(d.restaurant_id);
    if (!r.is_open || r.city !== user.city || violation(user, d)) continue;
    if (cuisine && r.cuisine.toLowerCase() !== cuisine.toLowerCase()) continue;
    if (query && !d.name.toLowerCase().includes(query.toLowerCase())) continue;
    if (d.price > (maxPrice ?? Infinity) || d.rating < minRating || d.spice_level < minSpice) continue;
    const minutes = eta(user, r, d.prep_minutes);
    if (minutes <= (maxEta ?? Infinity)) out.push({ ...d, restaurant: r.name, eta: minutes });
  }
  return out.sort((a, b) => b.rating - a.rating).slice(0, 10);
}

export function viewCart(user) {
  const items = [...(carts.get(user.id) ?? [])].map(([id, qty]) => {
    const d = dishes.get(id);
    return { id, name: d.name, qty, price: d.price, restaurantId: d.restaurant_id };
  });
  return { items, total: items.reduce((s, i) => s + i.price * i.qty, 0) };
}

// qty is the new quantity (so "make it two" is qty 2); 0 removes the dish.
export function setItem(user, dishId, qty) {
  const d = dishes.get(dishId) ?? fail('unknown dish');
  if (!Number.isInteger(qty) || qty < 0 || qty > 50) fail('quantity must be 0 to 50');
  const cart = new Map(carts.get(user.id));
  if (qty === 0) cart.delete(dishId);
  else {
    const r = restaurants.get(d.restaurant_id);
    if (!r.is_open) fail('restaurant is closed');
    if (r.city !== user.city) fail('restaurant does not deliver to your city');
    const why = violation(user, d);
    if (why) fail(why);
    if (viewCart(user).items.some(i => i.restaurantId !== r.id)) fail('cart has another restaurant; remove it first');
    cart.set(dishId, qty);
  }
  carts.set(user.id, cart);
  return viewCart(user);
}

const snapshot = (user, cart) => JSON.stringify([user.diet, user.allergens, cart.items]);
function check(user, cart) {
  if (!cart.items.length) fail('cart is empty');
  for (const i of cart.items) {
    if (!restaurants.get(i.restaurantId).is_open) fail('restaurant is closed');
    const why = violation(user, dishes.get(i.id));
    if (why) fail(why);
  }
}

export function previewOrder(user, now = Date.now()) {
  const cart = viewCart(user);
  check(user, cart);
  const confirmationId = randomUUID();
  confirmations.set(confirmationId, { userId: user.id, snap: snapshot(user, cart), expires: now + 5 * 60_000 });
  return { confirmationId, ...cart, needsLargeOrderConfirm: cart.total > 2000, overBudget: cart.total > user.budget };
}

export function placeOrder(user, confirmationId, { confirmLarge = false } = {}, now = Date.now()) {
  const c = confirmations.get(confirmationId);
  if (!c || c.userId !== user.id) fail('invalid confirmation id');
  if (now > c.expires) fail('confirmation expired; preview again');
  const cart = viewCart(user);
  check(user, cart);
  if (c.snap !== snapshot(user, cart)) fail('cart or profile changed; preview again');
  if (cart.total > 2000 && !confirmLarge) fail('order above ₹2,000 needs a second confirmation');
  confirmations.delete(confirmationId);
  const order = { id: randomUUID(), userId: user.id, ...cart, status: 'PLACED', placedAt: now };
  orders.set(order.id, order);
  carts.delete(user.id);
  return order;
}

// Load one user's stored state, and read it back. Call both around a synchronous operation.
export function hydrate(userId, s) {
  carts.set(userId, new Map(s.cart));
  for (const [id, c] of s.confirmations) confirmations.set(id, c);
  for (const o of s.orders) orders.set(o.id, o);
}
export function dump(userId) {
  const mine = [...confirmations].filter(([, c]) => c.userId === userId);
  const own = [...orders.values()].filter(o => o.userId === userId);
  const state = { cart: [...(carts.get(userId) ?? [])], confirmations: mine.filter(([, c]) => c.expires > Date.now()), orders: own };
  carts.delete(userId);
  mine.forEach(([id]) => confirmations.delete(id));
  own.forEach(o => orders.delete(o.id));
  return state;
}

// Simulator: status follows elapsed time, so no background job is needed.
const STEPS = ['PLACED', 'ACCEPTED', 'PREPARING', 'OUT_FOR_DELIVERY', 'DELIVERED'];
function findOrder(user, id, now) {
  const o = orders.get(id);
  if (!o || o.userId !== user.id) fail('order not found');
  o.placedAt ??= now;
  if (o.status !== 'CANCELLED') o.status = STEPS[Math.min(4, Math.floor((now - o.placedAt) / 60_000))];
  return o;
}
export const trackOrder = (user, id, now = Date.now()) => ({ ...findOrder(user, id, now) });
export function cancelOrder(user, id, now = Date.now()) {
  const o = findOrder(user, id, now);
  if (!['PLACED', 'ACCEPTED'].includes(o.status)) fail(`cannot cancel: order is ${o.status}`);
  o.status = 'CANCELLED';
  return { ...o };
}
