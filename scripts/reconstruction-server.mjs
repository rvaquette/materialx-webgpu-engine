import { randomBytes } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { createServer, loadEnv } from 'vite';
import { ReconstructionAgent } from '../tools/reconstruction-agent.mjs';
import { reconstructionApi } from '../tools/reconstruction-api.mjs';
import { ReconstructionMesh } from '../tools/reconstruction-mesh.mjs';

const token = randomBytes(32).toString('hex');
const root = fileURLToPath(new URL('..', import.meta.url));
const env = { ...loadEnv('development', root, 'MX_'), ...process.env };
const agent = new ReconstructionAgent();
const mesh = new ReconstructionMesh({ env });
let origin;
const api = reconstructionApi({ token, origin: () => origin, agent, mesh });
const server = await createServer({
  root,
  server: { host: '127.0.0.1', port: 0, strictPort: true, open: false, hmr: false },
  plugins: [{ name: 'reconstruction-api', configureServer: vite => { vite.middlewares.use(api); } }],
});
try {
  await server.listen();
  const address = server.httpServer?.address();
  if (!address || typeof address === 'string') throw new Error('Le serveur local n’a pas de port TCP.');
  origin = `http://127.0.0.1:${address.port}`;
  console.log(`Reconstruction locale : ${origin}/reconstruction.html#${token}`);
  console.log('Arrêter avec Ctrl+C. Le jeton de cette adresse donne accès à l’outil local : ne le partagez pas.');
} catch (error) {
  await mesh.close();
  await agent.close();
  await server.close();
  throw error;
}

let closing = false;
async function shutdown() {
  if (closing) return;
  closing = true;
  try { await Promise.all([agent.close(), mesh.close()]); }
  finally { await server.close(); }
}
process.once('SIGINT', () => void shutdown().catch(error => { console.error(error); process.exitCode = 1; }));
process.once('SIGTERM', () => void shutdown().catch(error => { console.error(error); process.exitCode = 1; }));
