import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import { defineConfig, devices } from '@playwright/test';

// Les tests de bout en bout tournent contre le vrai serveur (interface compilée par `npm run build`),
// sur une base neuve à chaque exécution, remplie avec les données de démo publiques.
const PORT = 8899;
process.env.E2E_DATA_DIR ??= mkdtempSync(path.join(os.tmpdir(), 'outils-e2e-'));

export default defineConfig({
  testDir: 'tests/e2e',
  // Une seule base partagée : les fichiers de test s'exécutent l'un après l'autre.
  fullyParallel: false,
  workers: 1,
  timeout: 40_000,
  expect: { timeout: 8_000 },
  reporter: [['list']],
  use: {
    baseURL: `http://localhost:${PORT}`,
    locale: 'fr-BE',
    timezoneId: 'Europe/Brussels',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    { name: 'telephone', use: { ...devices['Pixel 7'] }, testIgnore: /admin\.spec\.ts/ },
    { name: 'ordinateur', use: { ...devices['Desktop Chrome'] }, testMatch: /admin\.spec\.ts/ },
  ],
  webServer: {
    command: 'node src/server/index.ts',
    url: `http://localhost:${PORT}/api/config`,
    reuseExistingServer: false,
    timeout: 30_000,
    env: {
      PORT: String(PORT),
      HOST: '127.0.0.1',
      DATA_DIR: process.env.E2E_DATA_DIR,
      PUBLIC_URL: `http://localhost:${PORT}`,
      ADMIN_EMAIL: 'admin@example.org',
      ADMIN_PASSWORD: 'admin-e2e-secret',
      SEED_DEMO: '1',
      SEED_FILE: 'seed/demo.json',
      DEMO_PASSWORD: 'demo-e2e-secret',
      RATE_LIMIT: '0',
      SCRYPT_LOG_N: '11',
    },
  },
});
