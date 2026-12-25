import { createHash, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto';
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

const accounts = new Map(), sessions = new Map(); // local tests only
async function tables() {
  if (!sql) return;
  await sql`CREATE TABLE IF NOT EXISTS accounts (email text PRIMARY KEY, salt text NOT NULL, pass text NOT NULL, user_id text NOT NULL)`;
  await sql`CREATE TABLE IF NOT EXISTS sessions (id text PRIMARY KEY, user_id text NOT NULL)`;
}
const digest = (password, salt) => scryptSync(password, salt, 32).toString('hex');
const account = async email => sql ? (await sql`SELECT salt, pass, user_id FROM accounts WHERE email = ${email}`)[0] : accounts.get(email);

export async function signUp(email, password, profile) {
  await tables();
  if (await account(email)) throw new Error('email taken');
  const token = await createUser(profile), id = hash(token), salt = randomBytes(16).toString('hex'), pass = digest(password, salt);
  if (sql) await sql`INSERT INTO accounts (email, salt, pass, user_id) VALUES (${email}, ${salt}, ${pass}, ${id})`;
  else accounts.set(email, { salt, pass, user_id: id });
  return token;
}

export async function logIn(email, password) {
  await tables();
  const a = await account(email);
  if (!a || !timingSafeEqual(Buffer.from(a.pass), Buffer.from(digest(password, a.salt)))) return null;
  const token = randomBytes(32).toString('hex');
  if (sql) await sql`INSERT INTO sessions (id, user_id) VALUES (${hash(token)}, ${a.user_id})`;
  else sessions.set(hash(token), a.user_id);
  return token;
}

export async function findUser(token) {
  const id = hash(token);
  if (!sql) return mem.has(id) ? id : sessions.get(id) ?? null;
  if ((await sql`SELECT 1 FROM users WHERE id = ${id}`)[0]) return id;
  await tables();
  return (await sql`SELECT user_id FROM sessions WHERE id = ${id}`)[0]?.user_id ?? null;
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
