import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { act, ADMIN, apiAs, CAMILLE, findTool, locationId, login, snapshot, synced, toolState } from './helpers.ts';

/** Rien ne dépasse de l'écran : ni tableau à faire défiler de côté, ni bouton coupé. */
async function fitsScreen(page: Page): Promise<void> {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  expect(overflow, `débordement horizontal sur ${new URL(page.url()).pathname}`).toBeLessThanOrEqual(1);
}

/** Date du jour à Bruxelles, décalée de quelques jours. */
function day(offset: number): string {
  return new Date(Date.now() + offset * 86_400_000).toLocaleDateString('sv-SE', { timeZone: 'Europe/Brussels' });
}

test.describe('administration sur téléphone', () => {
  test('chaque écran s’ouvre par le menu et tient dans la largeur du téléphone', async ({ page }) => {
    await login(page, ADMIN.email, ADMIN.password);
    await page.getByTestId('nav-admin').click();
    await expect(page.getByTestId('admin-tool-row').first()).toBeVisible();
    await fitsScreen(page);

    for (const section of ['transfers', 'users', 'locations', 'categories', 'statuses', 'alerts', 'labels', 'emails', 'tools']) {
      await page.getByRole('button', { name: 'Menu' }).click();
      await page.getByTestId(`admin-nav-${section}`).click();
      await expect(page).toHaveURL(new RegExp(`/admin/${section}`));
      // Le menu se referme pour laisser la place à l'écran choisi.
      await expect(page.getByTestId(`admin-nav-${section}`)).not.toBeInViewport();
      await page.waitForLoadState('networkidle');
      await fitsScreen(page);
    }
  });

  test('retrouver un outil et changer son statut depuis sa fiche en plein écran', async ({ page, baseURL }) => {
    const api = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    const snap = await snapshot(api);
    const tool = findTool(snap, 'Multimètre', 'Site Nord/Atelier/Outils mutualisés');
    const review = snap.statuses.find((status) => status.name === 'En révision');

    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/tools');
    await page.getByTestId('admin-search').fill('multimetre');
    const row = page.getByTestId('admin-tool-row');
    await expect(row).toHaveCount(1);
    // La ligne dit l'essentiel sans défilement : nom, code, lieu, statut.
    await expect(row).toContainText('Multimètre');
    await expect(row).toContainText(tool.code);
    await expect(row).toContainText('Outils mutualisés');
    await expect(row).toContainText('Bon état');

    await row.getByTestId('row-menu').click();
    await page.getByRole('menuitem', { name: 'Modifier' }).click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    const box = await dialog.boundingBox();
    expect(Math.round(box?.width ?? 0)).toBe(page.viewportSize()?.width);
    await fitsScreen(page);

    await page.getByTestId('tool-status').click();
    await page.getByRole('option', { name: 'En révision' }).click();
    await page.getByTestId('tool-save').click();
    await expect(dialog).toBeHidden();
    await expect(row).toContainText('En révision');
    expect((await toolState(api, tool.id)).statusId).toBe(review?.id);
  });

  test('cocher des outils dans la liste et préparer leurs étiquettes', async ({ page }) => {
    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/tools');
    await page.getByTestId('admin-search').fill('niveau a bulle');
    const rows = page.getByTestId('admin-tool-row');
    await expect(rows.first()).toBeVisible();
    const count = await rows.count();
    expect(count).toBeGreaterThan(1);

    await page.getByTestId('select-all').check();
    await page.getByTestId('print-labels').click();
    await expect(page).toHaveURL(/\/admin\/labels\?t=/);
    await expect(page.getByTestId('label')).toHaveCount(count);
    await fitsScreen(page);
  });

  test('valider une demande de compte depuis la liste', async ({ page, request }) => {
    const email = `mobile-${Date.now()}@example.org`;
    expect((await request.post('/api/auth/register', { data: { name: 'Sacha Mobile', email, locale: 'fr' } })).ok()).toBeTruthy();

    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/users');
    const row = page.locator(`[data-testid="user-row"][data-email="${email}"]`);
    await expect(row).toContainText('Sacha Mobile');
    await expect(row).toContainText('À valider');
    await fitsScreen(page);
    await row.getByTestId('approve').click();
    await expect(row).toContainText('Actif');
    await expect(row.getByTestId('approve')).toHaveCount(0);
  });

  test('transferts : valider, ouvrir le groupe depuis le planning, mettre en route, changer la date, déclarer l’arrivée', async ({ page, baseURL }) => {
    const camille = await apiAs(baseURL as string, CAMILLE);
    const snap = await snapshot(camille);
    const ladder = findTool(snap, 'Échelle télescopique', 'Site Nord/Réserve');
    const bit = findTool(snap, 'Mèche béton longue 16 × 600 mm', 'Site Nord/Atelier/Outils mutualisés');
    const destination = locationId(snap, 'Site Est/Local technique');
    const planned = day(2);
    for (const tool of [ladder, bit]) {
      await act(camille, { type: 'transfer_request', toolId: tool.id, toLocationId: destination, plannedDate: planned, remark: '' });
    }

    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/transfers');
    const calendar = page.getByTestId('transfers-calendar');
    await expect(calendar).toHaveAttribute('data-layout', 'mobile');
    await fitsScreen(page);

    // « À traiter » : valider d'un geste, sans ouvrir le groupe.
    const todo = page.getByTestId('todo-row').filter({ hasText: 'Échelle télescopique' });
    await todo.getByTestId('todo-approve').click();
    await expect(todo).toHaveCount(0);

    // Le planning liste les groupes du mois ; le suivant si la date tombe après la fin du mois.
    if (planned.slice(0, 7) !== day(0).slice(0, 7)) await calendar.locator('.fc-next-button').click();
    const group = calendar.getByText('2 outils → Site Est');
    await group.click();
    const dialog = page.getByRole('dialog');
    await expect(dialog).toBeVisible();
    await fitsScreen(page);
    const ladderRow = page.getByTestId('transfer-row').filter({ hasText: 'Échelle télescopique' });
    const bitRow = page.getByTestId('transfer-row').filter({ hasText: 'Mèche béton' });
    await expect(ladderRow).toHaveAttribute('data-state', 'approved');
    await expect(bitRow).toHaveAttribute('data-state', 'requested');

    await ladderRow.getByTestId('row-start').click();
    await expect(ladderRow).toHaveAttribute('data-state', 'in_transit');
    await page.getByTestId('group-start').click();
    await expect(bitRow).toHaveAttribute('data-state', 'in_transit');

    // Pas de glisser-déposer sur téléphone : la date se change ici.
    const later = day(3);
    await page.getByTestId('group-date').fill(later);
    await page.getByTestId('group-reschedule').click();
    await expect(dialog).toBeHidden();
    if (later.slice(0, 7) !== planned.slice(0, 7)) await calendar.locator('.fc-next-button').click();
    await calendar.getByText('2 outils → Site Est').click();
    await expect(dialog).toContainText(new Intl.DateTimeFormat('fr-BE', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(later)));

    await page.getByTestId('group-complete').click();
    await expect(ladderRow).toHaveAttribute('data-state', 'done');
    await expect(bitRow).toHaveAttribute('data-state', 'done');
    await synced(page);
    expect((await toolState(camille, ladder.id)).locationId).toBe(destination);
    expect((await toolState(camille, bit.id)).locationId).toBe(destination);
  });

  test('chargement raté : le message dit si c’est le réseau ou le serveur, et « Réessayer » relance', async ({ page, context }) => {
    await login(page, ADMIN.email, ADMIN.password);

    // Le tunnel répond à la place du serveur (page d'erreur, pas une réponse de l'application).
    await page.route('**/api/admin/users', (route) => route.fulfill({ status: 530, contentType: 'text/html', body: '<html>error 1033</html>' }));
    await page.goto('/admin/users');
    const failure = page.getByTestId('load-error');
    await expect(failure).toContainText('Le serveur est injoignable (code 530)');
    await page.unroute('**/api/admin/users');
    await page.getByTestId('load-retry').click();
    await expect(page.getByTestId('user-row').first()).toBeVisible();
    await expect(failure).toHaveCount(0);

    // Le téléphone n'a plus de réseau : un autre message, et le même bouton une fois le réseau revenu.
    await context.setOffline(true);
    await page.getByRole('button', { name: 'Menu' }).click();
    await page.getByTestId('admin-nav-emails').click();
    await expect(failure).toContainText('Pas de réseau');
    await context.setOffline(false);
    await page.getByTestId('load-retry').click();
    await expect(failure).toHaveCount(0);
    await expect(page.getByRole('heading', { name: 'Mails' })).toBeVisible();
  });

  test('sans SMTP, le journal des mails ne prétend pas qu’ils sont partis', async ({ page, baseURL }) => {
    const camille = await apiAs(baseURL as string, CAMILLE);
    const snap = await snapshot(camille);
    const tool = findTool(snap, 'Multimètre', 'Site Nord/Atelier/Outils mutualisés');
    const broken = snap.statuses.find((status) => status.name === 'Hors service');
    await act(camille, { type: 'status', toolId: tool.id, statusId: broken?.id });

    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/emails');
    const mail = page.getByTestId('email-row').filter({ hasText: 'Multimètre' }).first();
    await expect(mail).toBeVisible();
    await expect(mail.getByTestId('email-state')).toHaveText('non envoyé');
    await fitsScreen(page);
  });
});
