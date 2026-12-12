// Fichiers servis par le serveur : l'interface compilée (chargée en mémoire au démarrage) et les
// photos d'outils. Aucun chemin venant d'une requête n'est jamais concaténé à un dossier :
// l'interface est servie depuis une table de correspondance, les photos sur un nom strictement validé.

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.ico': 'image/x-icon',
  '.webp': 'image/webp',
  '.jpg': 'image/jpeg',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
};

export interface StaticFile {
  body: Buffer;
  type: string;
  /** Fichier au nom haché par le build : peut rester en cache indéfiniment. */
  immutable: boolean;
}

export interface StaticSite {
  get(urlPath: string): StaticFile | undefined;
  index: StaticFile | undefined;
  size: number;
}

/** Charge récursivement le dossier de l'interface compilée. Dossier absent : site vide (mode API seule). */
export function loadStaticSite(dir: string): StaticSite {
  const files = new Map<string, StaticFile>();
  const walk = (current: string, prefix: string): void => {
    for (const entry of readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      const url = `${prefix}/${entry.name}`;
      if (entry.isDirectory()) walk(full, url);
      else if (entry.isFile()) {
        files.set(url, {
          body: readFileSync(full),
          type: TYPES[path.extname(entry.name).toLowerCase()] ?? 'application/octet-stream',
          immutable: url.startsWith('/assets/'),
        });
      }
    }
  };
  if (existsSync(dir)) walk(dir, '');
  return { get: (urlPath) => files.get(urlPath), index: files.get('/index.html'), size: files.size };
}

export type ImageKind = 'webp' | 'jpg';

/** Reconnaît une image à ses premiers octets, sans se fier au type annoncé par le navigateur. */
export function sniffImage(bytes: Uint8Array): ImageKind | null {
  if (bytes.length >= 12) {
    const ascii = (from: number, to: number): string => String.fromCharCode(...bytes.subarray(from, to));
    if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'webp';
  }
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) return 'jpg';
  return null;
}

const MEDIA_NAME = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}(-t)?\.(webp|jpg)$/;

export function isMediaName(name: string): boolean {
  return MEDIA_NAME.test(name);
}

export function mediaType(name: string): string {
  return name.endsWith('.webp') ? 'image/webp' : 'image/jpeg';
}
