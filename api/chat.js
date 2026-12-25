import { runAgent } from '../src/agent.js';
import { findUser } from '../src/store.js';

export default async function handler(req, res) {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  const userId = token && await findUser(token);
  if (!userId) return res.writeHead(401).end();
  const { message, history = [] } = req.body ?? {};
  if (req.method !== 'POST' || typeof message !== 'string' || !Array.isArray(history)) return res.writeHead(400).end();
  res.writeHead(200, { 'Content-Type': 'application/x-ndjson', 'Cache-Control': 'no-cache' });
  const emit = e => res.write(JSON.stringify(e) + '\n');
  try { await runAgent(userId, history, message.slice(0, 1000), emit); }
  catch (e) { console.error(e); emit({ type: 'text', text: 'Genie could not finish that. Check your cart, then try again.' }); }
  res.end();
}
