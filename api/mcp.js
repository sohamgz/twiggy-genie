import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { buildServer } from '../src/mcp.js';
import { findUser } from '../src/store.js';

export default async function handler(req, res) {
  const token = req.headers.authorization?.match(/^Bearer (.+)$/)?.[1];
  const userId = token && await findUser(token);
  if (!userId) return res.writeHead(401, { 'WWW-Authenticate': 'Bearer' }).end();
  if (req.method !== 'POST') return res.writeHead(405).end();
  const transport = new StreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await buildServer(userId).connect(transport);
  await transport.handleRequest(req, res, req.body);
}
