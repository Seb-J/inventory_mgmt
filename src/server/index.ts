// Point d'entrée : ouvre la base, prépare les données de départ, lance le serveur HTTP et les
// tâches de fond (envoi des mails, ménage).

import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import path from 'node:path';

import { serve } from '@hono/node-server';

import { loadConfig } from './config.ts';
import { HOUR } from './context.ts';
import type { Ctx } from './context.ts';
import { openDb } from './db.ts';
import { createApp } from './http/app.ts';
import { createMailTransport } from './mailer.ts';
import { pruneExpired } from './services/auth.ts';
import { processEmailQueue } from './services/mail.ts';
import { bootstrap } from './services/seed.ts';

const config = loadConfig();
mkdirSync(config.dataDir, { recursive: true });

const ctx: Ctx = {
  db: openDb(path.join(config.dataDir, 'outils.sqlite')),
  config,
  now: () => Date.now(),
  uuid: () => randomUUID(),
  epoch: randomUUID(),
};

/** Le ménage est un confort : s'il échoue (disque plein, base occupée), on le note et le serveur continue. */
function prune(): void {
  try {
    pruneExpired(ctx);
  } catch (error) {
    console.error('ménage périodique en échec, nouvel essai plus tard', error);
  }
}

await bootstrap(ctx);
prune();

const mail = await createMailTransport(config);
const app = createApp({ ctx, mail });

let sending = false;
const mailTimer = setInterval(() => {
  if (sending) return;
  sending = true;
  processEmailQueue(ctx, mail)
    .catch((error: unknown) => console.error('envoi des mails', error))
    .finally(() => {
      sending = false;
    });
}, 5000);
const pruneTimer = setInterval(prune, 6 * HOUR);

const server = serve({ fetch: app.fetch, port: config.port, hostname: config.host }, (info) => {
  console.log(`${config.appName} écoute sur http://${info.address}:${info.port} (adresse publique : ${config.publicUrl})`);
  if (!mail.real) console.log('SMTP non configuré : les mails restent consultables dans Administration > Mails.');
});

function shutdown(): void {
  clearInterval(mailTimer);
  clearInterval(pruneTimer);
  server.close(() => {
    ctx.db.close();
    process.exit(0);
  });
  // Si des connexions traînent, on ne reste pas bloqué.
  setTimeout(() => process.exit(0), 5000).unref();
}
process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);
