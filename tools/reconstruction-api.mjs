import { timingSafeEqual } from 'node:crypto';

const PREFIX = '/__reconstruction/';
const MAX_BODY = 12 * 1024 * 1024;

function reply(res, status, value) {
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  res.end(JSON.stringify(value));
}

async function jsonBody(req) {
  const chunks = [];
  let length = 0;
  for await (const chunk of req) {
    length += chunk.length;
    if (length > MAX_BODY) throw new Error('Requête trop volumineuse.');
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
  catch { throw new Error('Requête JSON invalide.'); }
}

export function reconstructionApi({ token, origin, agent }) {
  const expected = Buffer.from(`Bearer ${token}`);
  return async (req, res, next) => {
    if (!req.url?.startsWith(PREFIX)) return next();
    const auth = Buffer.from(req.headers.authorization ?? '');
    if (req.headers.host !== new URL(origin()).host || req.headers.origin !== origin()
      || auth.length !== expected.length || !timingSafeEqual(auth, expected)) {
      reply(res, 403, { error: 'Accès local non autorisé.' });
      return;
    }
    try {
      if (req.url === `${PREFIX}models` && req.method === 'POST') {
        reply(res, 200, { models: await agent.listModels() });
      } else if (req.url === `${PREFIX}cancel` && req.method === 'POST') {
        reply(res, 200, { cancelled: await agent.cancel() });
      } else if (req.url === `${PREFIX}analyse` && req.method === 'POST') {
        if (req.headers['content-type'] !== 'application/json') throw new Error('La requête doit être en JSON.');
        const body = await jsonBody(req);
        if (!body || typeof body !== 'object' || Array.isArray(body)
          || Object.keys(body).sort().join(',') !== 'consent,image,mime,model,targets'
          || typeof body.image !== 'string' || body.image.length > MAX_BODY
          || !/^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/.test(body.image)
          || typeof body.model !== 'string' || body.model.length > 200) {
          throw new Error('Données d’analyse invalides.');
        }
        let finished = false;
        const cancelOnDisconnect = () => {
          if (!finished) void agent.cancel().catch(error => console.error(`Annulation : ${error.message}`));
        };
        res.on('close', cancelOnDisconnect);
        try {
          const scene = await agent.analyse({
            bytes: Buffer.from(body.image, 'base64'), mime: body.mime, model: body.model,
            consent: body.consent, targets: body.targets,
          });
          finished = true;
          if (!res.destroyed) reply(res, 200, { scene });
        } finally {
          finished = true;
          res.off('close', cancelOnDisconnect);
        }
      } else {
        reply(res, 404, { error: 'Opération inconnue.' });
      }
    } catch (error) {
      if (!res.destroyed) reply(res, 400, { error: error instanceof Error ? error.message : String(error) });
    }
  };
}
