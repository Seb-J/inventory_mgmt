import os from 'node:os';
import path from 'node:path';

import { chromium, devices, expect, test } from '@playwright/test';

import { act, apiAs, CAMILLE, findTool, login, snapshot, synced, toolState, writeQrVideo } from './helpers.ts';

test('le scanner lit un QR à la caméra et ouvre la fiche', async ({ baseURL }) => {
  const api = await apiAs(baseURL as string, CAMILLE);
  const tool = findTool(await snapshot(api), 'Clé à molette 250 mm', 'Site Nord/Atelier/Tableau 2');

  // Le QR porte un autre domaine, en majuscules : le scanner ne retient que le code.
  const video = path.join(os.tmpdir(), `qr-${tool.code}.y4m`);
  writeQrVideo(video, `HTTPS://ANCIEN-DOMAINE.EXAMPLE.ORG/T/${tool.code}`);

  const browser = await chromium.launch({
    args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-video-capture=${video}`],
  });
  try {
    const context = await browser.newContext({ ...devices['Pixel 7'], baseURL, permissions: ['camera'] });
    const page = await context.newPage();
    await login(page, CAMILLE);
    await page.getByTestId('nav-/scan').click();
    await expect(page.getByTestId('tool-code')).toHaveText(tool.code, { timeout: 20_000 });

    // « Je prends » ramène au scanner. L'étiquette est toujours devant la caméra : la fiche ne doit pas
    // se rouvrir toute seule (un second appui rangerait l'outil qu'on vient de prendre).
    await page.getByTestId('take').click();
    await expect(page).toHaveURL(/\/scan$/);
    await synced(page);
    await page.waitForTimeout(3500);
    await expect(page).toHaveURL(/\/scan$/);
    await expect(page.getByTestId('scanner-video')).toBeVisible();
    expect((await toolState(api, tool.id)).holderId).not.toBeNull();

    // Quitter le scanner puis y revenir exprès relit bien la même étiquette…
    await page.getByTestId('nav-/').click();
    await page.getByTestId('nav-/scan').click();
    await expect(page.getByTestId('tool-code')).toHaveText(tool.code, { timeout: 20_000 });
    // …et revenir de la fiche par le bouton Retour, sans rien faire, ne la rouvre pas en boucle.
    await page.goBack();
    await page.waitForTimeout(3500);
    await expect(page).toHaveURL(/\/scan$/);
  } finally {
    await browser.close();
    await act(api, { type: 'return', toolId: tool.id });
  }
});
