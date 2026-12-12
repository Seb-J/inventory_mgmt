import { writeFileSync } from 'node:fs';

import { expect, request } from '@playwright/test';
import type { APIRequestContext, Page } from '@playwright/test';
import QRCode from 'qrcode';

import type { EmailDTO, Snapshot, ToolDTO } from '../../src/shared/types.ts';

export const ADMIN = { email: 'admin@example.org', password: 'admin-e2e-secret' };
export const DEMO_PASSWORD = 'demo-e2e-secret';
export const CAMILLE = 'camille@example.org';
export const NOAH = 'noah@example.org';
export const LINA = 'lina@example.org';

export async function login(page: Page, email: string, password: string = DEMO_PASSWORD): Promise<void> {
  await page.goto('/login');
  await page.getByTestId('email').fill(email);
  await page.getByTestId('password').fill(password);
  await page.getByTestId('submit').click();
  await synced(page);
}

/** Attend que tout soit envoyé et que le catalogue soit à jour. */
export async function synced(page: Page): Promise<void> {
  const badge = page.getByTestId('sync-badge');
  await expect(badge).toHaveAttribute('data-status', 'idle');
  await expect(badge).toHaveAttribute('data-pending', '0');
}

/** Session d'API indépendante du navigateur, pour préparer ou vérifier l'état du serveur. */
export async function apiAs(baseURL: string, email: string, password: string = DEMO_PASSWORD): Promise<APIRequestContext> {
  const context = await request.newContext({ baseURL });
  const response = await context.post('/api/auth/login', { data: { email, password } });
  expect(response.ok(), `connexion API de ${email}`).toBeTruthy();
  return context;
}

export async function snapshot(api: APIRequestContext): Promise<Snapshot> {
  const response = await api.get('/api/sync');
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as Snapshot;
}

function locationPath(snap: Snapshot, id: string): string {
  const byId = new Map(snap.locations.map((l) => [l.id, l]));
  const names: string[] = [];
  let current = byId.get(id);
  while (current) {
    names.unshift(current.name);
    current = current.parentId ? byId.get(current.parentId) : undefined;
  }
  return names.join('/');
}

export function locationId(snap: Snapshot, path: string): string {
  const found = snap.locations.find((l) => locationPath(snap, l.id) === path);
  if (!found) throw new Error(`lieu inconnu : ${path}`);
  return found.id;
}

export function locationCode(snap: Snapshot, path: string): string {
  return snap.locations.find((l) => l.id === locationId(snap, path))?.code as string;
}

/** Un outil précis des données de démo : chaque test prend le sien pour ne pas gêner les autres. */
export function findTool(snap: Snapshot, name: string, path: string): ToolDTO {
  const found = snap.tools.find((tool) => tool.name === name && locationPath(snap, tool.locationId) === path);
  if (!found) throw new Error(`outil inconnu : ${name} (${path})`);
  return found;
}

export async function toolState(api: APIRequestContext, id: string): Promise<ToolDTO> {
  const tool = (await snapshot(api)).tools.find((t) => t.id === id);
  if (!tool) throw new Error(`outil absent du catalogue : ${id}`);
  return tool;
}

export async function act(api: APIRequestContext, action: Record<string, unknown>): Promise<void> {
  const response = await api.post('/api/actions', {
    data: { actions: [{ id: crypto.randomUUID(), occurredAt: Date.now(), ...action }] },
  });
  expect(response.ok()).toBeTruthy();
  const body = (await response.json()) as { results: Array<{ ok: boolean }> };
  expect(body.results[0]?.ok, JSON.stringify(body)).toBeTruthy();
}

export async function emails(adminApi: APIRequestContext): Promise<EmailDTO[]> {
  const response = await adminApi.get('/api/admin/emails');
  expect(response.ok()).toBeTruthy();
  return (await response.json()) as EmailDTO[];
}

/**
 * Fabrique une courte vidéo (format Y4M) montrant un QR code : Chromium peut la diffuser comme
 * fausse caméra, ce qui permet de tester le vrai scanner.
 */
export function writeQrVideo(file: string, text: string): void {
  const modules = QRCode.create(text, { errorCorrectionLevel: 'M' }).modules;
  const width = 640;
  const height = 480;
  const quiet = 4;
  // Le scanner ne regarde que le centre de l'image : le QR en occupe à peu près la moitié.
  const scale = Math.floor((height * 0.5) / (modules.size + 2 * quiet));
  const side = (modules.size + 2 * quiet) * scale;
  const left = Math.floor((width - side) / 2) + quiet * scale;
  const top = Math.floor((height - side) / 2) + quiet * scale;

  const luma = Buffer.alloc(width * height, 235);
  for (let row = 0; row < modules.size; row++) {
    for (let col = 0; col < modules.size; col++) {
      if (!modules.get(row, col)) continue;
      for (let y = 0; y < scale; y++) {
        luma.fill(16, (top + row * scale + y) * width + left + col * scale, (top + row * scale + y) * width + left + (col + 1) * scale);
      }
    }
  }
  const chroma = Buffer.alloc((width / 2) * (height / 2), 128);
  const frame = Buffer.concat([Buffer.from('FRAME\n'), luma, chroma, chroma]);
  const header = Buffer.from(`YUV4MPEG2 W${width} H${height} F10:1 Ip A1:1 C420jpeg\n`);
  writeFileSync(file, Buffer.concat([header, ...Array.from({ length: 10 }, () => frame)]));
}
