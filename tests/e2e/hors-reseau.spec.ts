import { expect, test } from '@playwright/test';

import { act, apiAs, CAMILLE, findTool, login, NOAH, snapshot, synced, toolState } from './helpers.ts';

test('hors réseau : catalogue consultable, geste mis en file, envoyé au retour du réseau', async ({ page, context, baseURL }) => {
  const api = await apiAs(baseURL as string, CAMILLE);
  const tool = findTool(await snapshot(api), 'Visseuse sans fil', 'Site Nord/Atelier/Tableau 3');

  await login(page, CAMILLE);
  // Dès la première visite, sans recharger la page, le service worker prend la main : c'est lui qui
  // sert l'application sans réseau et qui met les photos en cache.
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBeTruthy();
  await synced(page);

  await context.setOffline(true);
  await page.reload();
  await expect(page.getByTestId('tool-row').first()).toBeVisible();
  await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-status', 'offline');

  // Recherche et ouverture d'une fiche, toujours sans réseau.
  await page.getByTestId('search').fill('visseuse');
  await page.locator(`[data-testid="tool-row"][data-code="${tool.code}"]`).click();
  await page.getByTestId('take').click();
  await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-pending', '1');
  expect((await toolState(api, tool.id)).holderId, 'le serveur ne sait encore rien').toBeNull();

  // L'outil apparaît déjà comme étant à moi, et la file survit à un rechargement.
  await page.goto('/?mine=1');
  await expect(page.locator(`[data-testid="tool-row"][data-code="${tool.code}"]`)).toBeVisible();
  await page.getByTestId('sync-badge').click();
  await expect(page.getByTestId('pending-action')).toHaveCount(1);

  await context.setOffline(false);
  await page.getByTestId('sync-now').click();
  await synced(page);
  await expect(page.getByTestId('pending-action')).toHaveCount(0);
  expect((await toolState(api, tool.id)).holderId).not.toBeNull();
  await act(api, { type: 'return', toolId: tool.id });
});

test('hors réseau puis conflit : un geste dépassé par un collègue est signalé, pas appliqué', async ({ page, context, baseURL }) => {
  const noah = await apiAs(baseURL as string, NOAH);
  const tool = findTool(await snapshot(noah), 'Testeur de tension', 'Site Sud/Atelier/Tableau 1');

  await login(page, CAMILLE);
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready;
  });
  await page.reload();
  await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBeTruthy();
  await synced(page);

  // Camille, sans réseau, note qu'elle prend l'outil…
  await context.setOffline(true);
  await page.goto(`/t/${tool.code}`);
  await page.getByTestId('take').click();
  await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-pending', '1');

  // …mais entre-temps Noah, lui connecté, l'a réellement pris.
  await page.waitForTimeout(6000);
  await act(noah, { type: 'take', toolId: tool.id });

  await context.setOffline(false);
  await page.getByTestId('sync-badge').click();
  await page.getByTestId('sync-now').click();
  await expect(page.getByTestId('sync-issue')).toHaveCount(1);
  await expect(page.getByTestId('sync-issue')).toContainText('Testeur de tension');
  await expect(page.getByTestId('sync-issue')).toContainText('changé entre-temps');
  await expect(page.getByTestId('pending-action')).toHaveCount(0);

  // La fiche montre la réalité : l'outil est chez Noah.
  await page.goto(`/t/${tool.code}`);
  await expect(page.getByTestId('tool-sheet')).toContainText('Noah Peeters');
  const me = ((await (await (await apiAs(baseURL as string, CAMILLE)).get('/api/auth/me')).json()) as { user: { id: string } }).user.id;
  expect((await toolState(noah, tool.id)).holderId).not.toBe(me);
  await act(noah, { type: 'return', toolId: tool.id });
});
