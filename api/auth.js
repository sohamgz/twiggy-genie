import { z } from 'zod';
import { signUp, logIn } from '../src/store.js';

const Creds = z.object({ action: z.enum(['signup', 'login']), email: z.string().email().toLowerCase(), password: z.string().min(8).max(100) });
const Profile = z.object({ diet: z.enum(['veg', 'jain', 'eggetarian', 'nonveg']), allergens: z.array(z.string().trim().toLowerCase()), city: z.string(), budget: z.number().positive(), address: z.string().min(3) });

export default async function handler(req, res) {
  const send = (code, body) => res.writeHead(code, { 'Content-Type': 'application/json' }).end(JSON.stringify(body));
  if (req.method !== 'POST') return send(405, {});
  const c = Creds.safeParse(req.body);
  if (!c.success) return send(400, { error: 'Enter a valid email and a password of 8 characters or more.' });
  const { action, email, password } = c.data;
  if (action === 'login') {
    const token = await logIn(email, password);
    return token ? send(200, { token }) : send(401, { error: 'Email or password is wrong.' });
  }
  const p = Profile.safeParse(req.body.profile);
  if (!p.success) return send(400, { error: 'Fill in your address, city, diet and budget.' });
  try { send(200, { token: await signUp(email, password, p.data) }); }
  catch (e) { send(400, { error: ['email taken', 'unknown city'].includes(e.message) ? e.message : 'Sign-up failed. Try again.' }); }
}
