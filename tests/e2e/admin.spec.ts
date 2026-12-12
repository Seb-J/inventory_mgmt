import { expect, test } from '@playwright/test';

import { act, ADMIN, apiAs, emails, findTool, LINA, locationId, login, NOAH, snapshot, synced, toolState } from './helpers.ts';

// Une vraie image (l'icône de l'application, 512 × 512) pour tester l'envoi d'une photo.
const PHOTO = 'src/web/public/icon-512.png';

test.describe('parcours admin', () => {
  test('créer une fiche avec photo, la dupliquer, imprimer les étiquettes, archiver', async ({ page, baseURL }) => {
    const name = `Meuleuse ${Date.now()}`;
    await login(page, ADMIN.email, ADMIN.password);
    await page.getByTestId('nav-admin').click();

    await page.getByTestId('new-tool').click();
    await page.getByTestId('tool-name').fill(name);
    await page.getByTestId('tool-location').click();
    await page.getByRole('option', { name: 'Réserve' }).click();
    await page.getByTestId('tool-description').fill('Disque 125 mm');
    await page.locator('input[type="file"]').setInputFiles(PHOTO);
    await expect(page.getByTestId('photo-preview')).toBeVisible();
    await page.getByTestId('tool-save').click();

    await page.getByTestId('admin-search').fill(name);
    const rows = page.getByTestId('admin-tool-row');
    await expect(rows).toHaveCount(1);
    await expect(rows.first().locator('img')).toBeVisible();

    await rows.first().getByTestId('row-menu').click();
    await page.getByRole('menuitem', { name: 'Dupliquer' }).click();
    await page.getByTestId('duplicate-count').fill('2');
    await page.getByTestId('duplicate-submit').click();
    await expect(rows).toHaveCount(3);

    // Étiquettes : une par fiche, chacune avec son propre code dans le QR.
    await page.getByTestId('select-all').check();
    await page.getByTestId('print-labels').click();
    const labels = page.getByTestId('label');
    await expect(labels).toHaveCount(3);
    const code = (await labels.first().getAttribute('data-code')) as string;
    await expect(labels.first().locator('[data-qr]')).toHaveAttribute('data-qr', `${(baseURL as string).toUpperCase()}/T/${code}`);
    await expect(labels.first().locator('svg')).toBeVisible();
    await expect(labels.first()).toContainText(code);

    await page.getByTestId('admin-nav-tools').click();
    await page.getByTestId('admin-search').fill(name);
    await rows.first().getByTestId('row-menu').click();
    await page.getByRole('menuitem', { name: 'Archiver' }).click();
    await page.getByTestId('confirm-archive').click();
    await expect(rows).toHaveCount(2);

    const api = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    expect((await snapshot(api)).tools.filter((tool) => tool.name === name)).toHaveLength(2);
  });

  test('créer un utilisateur : le lien de mot de passe apparaît dans les mails', async ({ page }) => {
    const email = `recrue-${Date.now()}@example.org`;
    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/users');
    await page.getByTestId('new-user').click();
    await page.getByTestId('user-name').fill('Nouvelle Recrue');
    await page.getByTestId('user-email').fill(email);
    await page.getByTestId('user-save').click();
    await expect(page.locator(`[data-testid="user-row"][data-email="${email}"]`)).toContainText('pas encore choisi');

    await page.getByTestId('admin-nav-emails').click();
    const row = page.locator(`[data-testid="email-row"][data-recipient="${email}"]`);
    await row.click();
    await expect(row.getByTestId('email-body')).toContainText('/reset/');
  });

  test('lieux : ajouter un emplacement et retrouver son étiquette', async ({ page }) => {
    const name = `Étagère ${Date.now()}`;
    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/locations');
    const parent = page.locator('[data-testid="tree-row"][data-name="Réserve"]');
    await parent.getByTestId('tree-menu').click();
    await page.getByRole('menuitem', { name: 'Ajouter dedans' }).click();
    await page.getByTestId('tree-name').fill(name);
    await page.getByTestId('tree-submit').click();

    const created = page.locator(`[data-testid="tree-row"][data-name="${name}"]`);
    await expect(created).toBeVisible();
    await created.getByTestId('tree-menu').click();
    await page.getByRole('menuitem', { name: 'Étiquette' }).click();
    await expect(page.getByTestId('label')).toHaveCount(1);
    await expect(page.getByTestId('label').first()).toHaveAttribute('data-kind', 'location');
  });

  test('transferts : la demande apparaît « à traiter », validation depuis le calendrier', async ({ page, baseURL }) => {
    const lina = await apiAs(baseURL as string, LINA);
    const admin = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    const snap = await snapshot(lina);
    const tool = findTool(snap, 'Carotteuse', 'Site Nord/Atelier/Outils mutualisés');
    const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Brussels' });
    await act(lina, { type: 'transfer_request', toolId: tool.id, toLocationId: locationId(snap, 'Site Ouest/Local technique'), plannedDate: today, remark: '' });

    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/transfers');
    const todo = page.getByTestId('todo-row').filter({ hasText: 'Carotteuse' });
    await expect(todo).toBeVisible();
    await expect(page.getByTestId('transfers-calendar')).toContainText('Site Ouest');

    await todo.getByTestId('todo-approve').click();
    await expect(todo).toHaveCount(0);

    // Le bloc du calendrier ouvre le détail du groupe : mise en route puis arrivée.
    await page.getByTestId('transfers-calendar').getByText('Site Ouest').first().click();
    const row = page.getByTestId('transfer-row').filter({ hasText: 'Carotteuse' });
    await expect(row).toHaveAttribute('data-state', 'approved');
    await row.getByTestId('row-start').click();
    await expect(row).toHaveAttribute('data-state', 'in_transit');
    await row.getByTestId('row-complete').click();
    await expect(row).toHaveAttribute('data-state', 'done');
    await synced(page);

    const after = (await snapshot(admin)).tools.find((t) => t.id === tool.id);
    expect(after?.locationId).toBe(locationId(snap, 'Site Ouest/Local technique'));
    expect((await emails(admin)).some((mail) => mail.kind === 'transfer_requested' && mail.body.includes(tool.code))).toBeTruthy();
  });

  test('repérer les outils en mauvais état et corriger le lieu d’une fiche', async ({ page, baseURL }) => {
    const admin = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    const noah = await apiAs(baseURL as string, NOAH);
    const snap = await snapshot(admin);
    const tool = findTool(snap, 'Cintreuse', 'Site Nord/Atelier/Outils mutualisés');
    const broken = snap.statuses.find((status) => status.name === 'En révision')?.id;
    await act(noah, { type: 'status', toolId: tool.id, statusId: broken });

    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/tools');
    await page.getByPlaceholder('Statut').click();
    await page.getByRole('option', { name: 'Pas en bon état' }).click();
    const row = page.locator(`[data-testid="admin-tool-row"][data-code="${tool.code}"]`);
    await expect(row).toContainText('En révision');
    for (const other of await page.getByTestId('admin-tool-row').all()) await expect(other).not.toContainText('Bon état');

    // Correction du lieu depuis la fiche. Pendant que l'éditeur est ouvert, un technicien remet l'outil en bon état :
    // l'enregistrement de l'admin ne doit pas annuler ce changement.
    await row.getByTestId('row-menu').click();
    await page.getByRole('menuitem', { name: 'Modifier' }).click();
    const ok = snap.statuses.find((status) => status.isDefault)?.id;
    await act(noah, { type: 'status', toolId: tool.id, statusId: ok });
    await page.getByTestId('tool-location').click();
    await page.getByRole('option', { name: 'Tableau 2' }).click();
    await page.getByTestId('tool-save').click();
    await synced(page);

    const after = await toolState(admin, tool.id);
    expect(after.locationId).toBe(locationId(snap, 'Site Nord/Atelier/Tableau 2'));
    expect(after.statusId, 'le statut posé par le technicien est conservé').toBe(ok);
    const timeline = (await (await admin.get(`/api/tools/${tool.id}/timeline`)).json()) as { events: Array<{ type: string }> };
    expect(timeline.events[0]?.type).toBe('location_set');
  });

  test('statuts et destinataires d’alerte : régler qui est prévenu de quoi', async ({ page, baseURL }) => {
    const admin = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    const statusName = `Prêté ${Date.now()}`;
    const recipient = `chef-est-${Date.now()}@example.org`;

    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/statuses');
    await page.getByTestId('status-name').fill(statusName);
    await page.getByTestId('status-add').click();
    const statusRow = page.locator(`[data-testid="status-row"][data-name="${statusName}"]`);
    await expect(statusRow).toBeVisible();
    await statusRow.getByTestId('status-alert').check();
    await synced(page);

    await page.getByTestId('admin-nav-alerts').click();
    await page.getByTestId('alert-type').click();
    await page.getByRole('option', { name: 'Changement de statut' }).click();
    await page.getByTestId('alert-site').click();
    await page.getByRole('option', { name: 'Site Est' }).click();
    await page.getByTestId('alert-email').fill(recipient);
    await page.getByTestId('alert-add').click();
    await expect(page.getByTestId('alerts-status_changed').getByTestId('recipient-row').filter({ hasText: recipient })).toContainText('Site Est');

    // Un technicien passe un outil du Site Est dans ce nouveau statut : le destinataire du site est prévenu,
    // pas pour un outil d'un autre site.
    const snap = await snapshot(admin);
    const status = snap.statuses.find((s) => s.name === statusName);
    expect(status?.emailAlert).toBe(true);
    const lina = await apiAs(baseURL as string, LINA);
    const here = findTool(snap, 'Pince universelle', 'Site Est/Local technique/Tableau 1');
    const elsewhere = findTool(snap, 'Pince universelle', 'Site Ouest/Local technique/Tableau 1');
    await act(lina, { type: 'status', toolId: here.id, statusId: status?.id });
    await act(lina, { type: 'status', toolId: elsewhere.id, statusId: status?.id });
    const sent = (await emails(admin)).filter((mail) => mail.recipient === recipient);
    expect(sent).toHaveLength(1);
    expect(sent[0]?.body).toContain(here.code);
  });

  test('désactiver un utilisateur lui ferme l’accès', async ({ page, baseURL }) => {
    const admin = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    const email = `depart-${Date.now()}@example.org`;
    await admin.post('/api/admin/users', { data: { name: 'Sur le Départ', email, role: 'tech' } });
    const invite = (await emails(admin)).find((mail) => mail.kind === 'invite' && mail.recipient === email);
    const token = /\/reset\/([\w-]+)/.exec(invite?.body ?? '')?.[1];
    await admin.post('/api/auth/reset', { data: { token, password: 'motdepasse-solide' } });
    const session = await apiAs(baseURL as string, email, 'motdepasse-solide');

    await login(page, ADMIN.email, ADMIN.password);
    await page.goto('/admin/users');
    const row = page.locator(`[data-testid="user-row"][data-email="${email}"]`);
    await row.getByTestId('user-menu').click();
    await page.getByRole('menuitem', { name: 'Désactiver' }).click();
    await expect(row).toContainText('Désactivé');

    expect((await session.get('/api/sync')).status(), 'la session ouverte est coupée').toBe(401);
    const again = await session.post('/api/auth/login', { data: { email, password: 'motdepasse-solide' } });
    expect(again.ok()).toBeFalsy();
  });

  test('un technicien n’a pas accès à l’administration', async ({ page, baseURL }) => {
    await login(page, LINA);
    await expect(page.getByTestId('nav-admin')).toHaveCount(0);
    await page.goto('/admin/tools');
    await expect(page).toHaveURL(/\/$/);
    const lina = await apiAs(baseURL as string, LINA);
    expect((await lina.get('/api/admin/users')).status()).toBe(403);
    expect((await lina.get('/api/admin/emails')).status()).toBe(403);
  });
});
