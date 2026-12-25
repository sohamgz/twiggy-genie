import { z } from 'zod';
import { createUser } from '../../src/store.js';

const Profile = z.object({ diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']), allergens: z.array(z.string().toLowerCase()), city: z.string(), budget: z.number().positive() });

export default async function handler(req, res) {
  if (req.method !== 'POST') return res.writeHead(405).end();
  const send = (code, body) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  const p = Profile.safeParse(req.body);
  if (!p.success) return send(400, { error: 'invalid profile' });
  try { send(200, { token: await createUser(p.data) }); }
  catch (e) { send(e.message === 'unknown city' ? 400 : 500, { error: e.message === 'unknown city' ? e.message : 'server error' }); }
}
