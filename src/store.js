import { createHash, randomBytes } from 'node:crypto';
import { neon } from '@neondatabase/serverless';
import * as core from './core.js';

const url = process.env.DATABASE_URL;
if (!url && process.env.VERCEL) throw new Error('DATABASE_URL is not set');
const sql = url ? neon(url) : null, mem = new Map(); // memory is for local tests only
const hash = t => createHash('sha256').update(t).digest('hex');

export async function createUser(profile) {
  const token = randomBytes(32).toString('hex'), id = hash(token);
  const centre = [...core.restaurants.values()].filter(r => r.city === profile.city);
  if (!centre.length) throw new Error('unknown city');
  const avg = k => centre.reduce((s, r) => s + r[k], 0) / centre.length;
  const state = { profile: { ...profile, lat: avg('lat'), lng: avg('lng') }, cart: [], confirmations: [], orders: [] };
  if (sql) {
    await sql`CREATE TABLE IF NOT EXISTS users (id text PRIMARY KEY, version int NOT NULL DEFAULT 0, state jsonb NOT NULL)`;
    await sql`INSERT INTO users (id, state) VALUES (${id}, ${JSON.stringify(state)})`;
  } else mem.set(id, { version: 0, state });
  return token;
}

export async function findUser(token) {
  const id = hash(token);
  const row = sql ? (await sql`SELECT version, state FROM users WHERE id = ${id}`)[0] : mem.get(id);
  return row ? id : null;
}

// Version check: two concurrent calls (e.g. place_order twice) cannot both save.
export async function withUser(id, op) {
  const row = sql ? (await sql`SELECT version, state FROM users WHERE id = ${id}`)[0] : structuredClone(mem.get(id));
  const user = { id, ...row.state.profile };
  core.hydrate(id, row.state);
  let result, state;
  try { result = op(user); } finally { state = { profile: row.state.profile, ...core.dump(id) }; }
  const saved = sql
    ? (await sql`UPDATE users SET state = ${JSON.stringify(state)}, version = version + 1 WHERE id = ${id} AND version = ${row.version} RETURNING id`).length
    : mem.get(id).version === row.version && mem.set(id, { version: row.version + 1, state });
  if (!saved) throw new Error('state changed at the same time; retry');
  return result;
}
