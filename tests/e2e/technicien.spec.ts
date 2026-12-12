import { expect, test } from '@playwright/test';

import { act, ADMIN, apiAs, CAMILLE, emails, findTool, LINA, locationCode, login, NOAH, snapshot, synced, toolState } from './helpers.ts';

const BOARD = 'Site Nord/Atelier/Tableau 1';

test.describe('parcours technicien : gestes du quotidien', () => {
  test('recherche et filtre « Mes outils »', async ({ page }) => {
    await login(page, CAMILLE);
    await page.getByTestId('search').fill('sertis');
    await expect(page.getByTestId('tool-row')).toHaveCount(1);
    await expect(page.getByTestId('tool-row').first()).toContainText('Sertisseuse');
    // Recherche sans accent, sur la catégorie.
    await page.getByTestId('search').fill('electricite');
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await expect(page.getByTestId('tool-count')).not.toHaveText(/^0 /);
  });

  test('recherche tapée vite sur un téléphone lent : aucune lettre perdue, et correction au milieu du mot', async ({ page, context }) => {
    await login(page, CAMILLE);
    const cdp = await context.newCDPSession(page);
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 });
    const search = page.getByTestId('search');
    await search.pressSequentially('visseuse sans fil', { delay: 30 });
    await expect(search).toHaveValue('visseuse sans fil');
    await expect(page.getByTestId('tool-row').first()).toContainText('Visseuse sans fil');
    await expect(page).toHaveURL(/q=visseuse\+sans\+fil/);

    // Corriger au milieu du texte ne renvoie pas le curseur à la fin.
    await search.fill('pince');
    await search.focus();
    await search.evaluate((element: HTMLInputElement) => element.setSelectionRange(1, 1));
    await page.keyboard.type('XY', { delay: 30 });
    await expect(search).toHaveValue('pXYince');
    await cdp.send('Emulation.setCPUThrottlingRate', { rate: 1 });
  });

  test('le matin : prendre trois outils à la suite depuis le scanner, sans autre manipulation', async ({ page, baseURL }) => {
    const api = await apiAs(baseURL as string, LINA);
    const snap = await snapshot(api);
    const tools = ['Tournevis plat 4 mm', 'Tournevis cruciforme PH2', 'Pince à dénuder'].map((name) => findTool(snap, name, 'Site Nord/Atelier/Tableau 4'));

    await login(page, LINA);
    await page.getByTestId('nav-/scan').click();
    for (const tool of tools) {
      await page.getByTestId('manual-code').fill(tool.code);
      await page.getByTestId('manual-submit').click();
      await expect(page.getByTestId('tool-code')).toHaveText(tool.code);
      await page.getByTestId('take').click();
      // Retour immédiat au scanner, prêt pour l'outil suivant.
      await expect(page.getByTestId('manual-code')).toBeVisible();
    }
    await synced(page);

    await page.getByTestId('nav-/?mine=1').click();
    await expect(page.getByTestId('tool-row')).toHaveCount(3);
    const me = ((await (await api.get('/api/auth/me')).json()) as { user: { id: string } }).user.id;
    for (const tool of tools) expect((await toolState(api, tool.id)).holderId).toBe(me);

    // Le soir : tout ranger en repassant par « Mes outils ».
    for (let left = 3; left > 0; left--) {
      await expect(page.getByTestId('tool-row')).toHaveCount(left);
      await page.getByTestId('tool-row').first().click();
      await page.getByTestId('return').click();
    }
    await expect(page.getByTestId('tool-row')).toHaveCount(0);
    await synced(page);
    for (const tool of tools) expect((await toolState(api, tool.id)).holderId).toBeNull();
  });

  test('savoir ce qu’un collègue a pris : filtre par personne', async ({ page, baseURL }) => {
    const noah = await apiAs(baseURL as string, NOAH);
    const snap = await snapshot(noah);
    const tool = findTool(snap, 'Niveau à bulle 60 cm', 'Site Ouest/Local technique/Tableau 1');
    await act(noah, { type: 'take', toolId: tool.id });

    await login(page, CAMILLE);
    await page.getByTestId('filters-button').click();
    await page.getByTestId('filter-holder').click();
    await page.getByRole('option', { name: 'Noah Peeters' }).click();
    await page.keyboard.press('Escape');
    await expect(page.locator(`[data-testid="tool-row"][data-code="${tool.code}"]`)).toContainText('Noah Peeters');
    for (const row of await page.getByTestId('tool-row').all()) await expect(row).toContainText('Noah Peeters');
    // Le filtre est dans l'adresse : il survit à un aller-retour sur une fiche.
    await page.locator(`[data-testid="tool-row"][data-code="${tool.code}"]`).click();
    await expect(page.getByTestId('tool-code')).toHaveText(tool.code);
    await page.goBack();
    await expect(page).toHaveURL(/holder=/);
    await act(noah, { type: 'return', toolId: tool.id });
  });

  test('laisser plusieurs outils sur un site en scannant directement le QR du lieu', async ({ page, baseURL }) => {
    const lina = await apiAs(baseURL as string, LINA);
    const snap = await snapshot(lina);
    const board = 'Site Est/Local technique/Tableau 1';
    const tools = ['Marteau 500 g', 'Mètre ruban 5 m'].map((name) => findTool(snap, name, board));
    for (const tool of tools) await act(lina, { type: 'take', toolId: tool.id });
    const destination = locationCode(snap, 'Site Ouest/Local technique');

    await login(page, LINA);
    // Adresse telle que l'ouvre l'appareil photo du téléphone en scannant l'étiquette du lieu.
    await page.goto(`/L/${destination}`);
    await expect(page.getByTestId('location-sheet')).toContainText('Site Ouest');
    const checks = page.getByTestId('deposit-check');
    await expect(checks).toHaveCount(2);
    await expect(page.getByTestId('deposit-confirm')).toBeDisabled();
    await checks.nth(0).check();
    await checks.nth(1).check();
    await page.getByTestId('deposit-confirm').click();
    await synced(page);

    for (const tool of tools) {
      const after = await toolState(lina, tool.id);
      expect(after.holderId).toBeNull();
      expect(after.locationId).toBe(snap.locations.find((l) => l.code === destination)?.id);
    }
  });

  test('saisir le code, « Je prends », retour au scanner, puis « Je range »', async ({ page, baseURL }) => {
    const api = await apiAs(baseURL as string, CAMILLE);
    const tool = findTool(await snapshot(api), 'Pince universelle', BOARD);

    await login(page, CAMILLE);
    await page.getByTestId('nav-/scan').click();
    await page.getByTestId('manual-code').fill(tool.code.toLowerCase());
    await page.getByTestId('manual-submit').click();
    await expect(page.getByTestId('tool-code')).toHaveText(tool.code);
    await page.getByTestId('take').click();

    // Un geste, et on est de retour au scanner pour l'outil suivant.
    await expect(page).toHaveURL(/\/scan$/);
    await synced(page);
    expect((await toolState(api, tool.id)).holderId).not.toBeNull();

    await page.getByTestId('nav-/?mine=1').click();
    const mine = page.locator(`[data-testid="tool-row"][data-code="${tool.code}"]`);
    await expect(mine).toBeVisible();
    await mine.click();
    await page.getByTestId('return').click();
    await synced(page);
    expect((await toolState(api, tool.id)).holderId).toBeNull();
    // Retour à « Mes outils », où il n'apparaît plus.
    await expect(page).toHaveURL(/mine=1/);
    await expect(mine).toHaveCount(0);
  });

  test('« Je reprends » un outil au nom d’un collègue, après confirmation', async ({ page, baseURL }) => {
    const noah = await apiAs(baseURL as string, NOAH);
    const tool = findTool(await snapshot(noah), 'Pince coupante', BOARD);
    await act(noah, { type: 'take', toolId: tool.id });

    await login(page, CAMILLE);
    await page.goto(`/t/${tool.code}`);
    await expect(page.getByTestId('tool-sheet')).toContainText('Noah Peeters');
    await page.getByTestId('takeover').click();
    await page.getByTestId('confirm').click();
    await synced(page);

    const me = (await (await (await apiAs(baseURL as string, CAMILLE)).get('/api/auth/me')).json()) as { user: { id: string } };
    expect((await toolState(noah, tool.id)).holderId).toBe(me.user.id);
    await act(noah, { type: 'return', toolId: tool.id });
  });

  test('ranger l’outil d’un collègue demande confirmation', async ({ page, baseURL }) => {
    const noah = await apiAs(baseURL as string, NOAH);
    const tool = findTool(await snapshot(noah), 'Marteau 500 g', BOARD);
    await act(noah, { type: 'take', toolId: tool.id });

    await login(page, CAMILLE);
    await page.goto(`/t/${tool.code}`);
    await page.getByTestId('return').click();
    await expect(page.getByRole('dialog')).toContainText('Noah Peeters');
    await page.getByTestId('confirm').click();
    await synced(page);
    expect((await toolState(noah, tool.id)).holderId).toBeNull();
  });

  test('statut « Hors service » : mis à jour et alerte mail en file', async ({ page, baseURL }) => {
    const api = await apiAs(baseURL as string, CAMILLE);
    const admin = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    const tool = findTool(await snapshot(api), 'Testeur de tension', BOARD);

    await login(page, CAMILLE);
    await page.goto(`/t/${tool.code}`);
    await page.getByTestId('status-button').click();
    await page.getByRole('menuitem', { name: 'Hors service' }).click();
    await synced(page);
    await expect(page.getByTestId('status-button')).toContainText('Hors service');

    const alert = (await emails(admin)).find((mail) => mail.kind === 'status_changed' && mail.body.includes(tool.code));
    expect(alert?.recipient).toBe('gestion-outils@example.org');
    expect(alert?.subject).toContain('Hors service');
  });

  test('commentaire avec émoji dans l’historique', async ({ page, baseURL }) => {
    const api = await apiAs(baseURL as string, CAMILLE);
    const tool = findTool(await snapshot(api), 'Mètre ruban 5 m', BOARD);
    await login(page, CAMILLE);
    await page.goto(`/t/${tool.code}`);
    await page.getByRole('button', { name: '🔧' }).click();
    await page.getByTestId('comment-input').pressSequentially(' ruban qui coince');
    await page.getByTestId('comment-send').click();
    await synced(page);
    await expect(page.getByTestId('timeline')).toContainText('🔧 ruban qui coince');
    await expect(page.getByTestId('timeline')).toContainText('Camille Dubois');
  });

  test('déposer un outil sur un autre site en saisissant le code du lieu', async ({ page, baseURL }) => {
    const api = await apiAs(baseURL as string, CAMILLE);
    const admin = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    const snap = await snapshot(api);
    const tool = findTool(snap, 'Foreuse à percussion', BOARD);
    const destination = locationCode(snap, 'Site Sud/Atelier');

    await login(page, CAMILLE);
    await page.goto(`/t/${tool.code}`);
    await page.getByTestId('take').click();
    await synced(page);

    await page.goto(`/t/${tool.code}`);
    await page.getByTestId('deposit').click();
    await expect(page.getByTestId('deposit-target')).toContainText('Foreuse');
    // Un code d'outil n'est pas accepté ici : il faut celui du lieu.
    await page.getByTestId('manual-code').fill(tool.code);
    await page.getByTestId('manual-submit').click();
    await expect(page).toHaveURL(/\/scan\?for=/);
    await page.getByTestId('manual-code').fill(destination);
    await page.getByTestId('manual-submit').click();

    await expect(page.getByTestId('location-sheet')).toContainText('Site Sud');
    // L'outil désigné depuis sa fiche est déjà coché ; les autres outils qu'elle aurait en main ne le sont pas.
    await expect(page.getByRole('checkbox', { name: /Foreuse à percussion/ })).toBeChecked();
    await expect(page.getByRole('checkbox', { checked: true })).toHaveCount(1);
    await page.getByTestId('deposit-confirm').click();
    await synced(page);

    const after = await toolState(api, tool.id);
    expect(after.holderId).toBeNull();
    expect(after.locationId).toBe(snap.locations.find((l) => l.code === destination)?.id);
    const alerts = (await emails(admin)).filter((mail) => mail.kind === 'location_changed' && mail.body.includes(tool.code));
    expect(alerts.map((mail) => mail.recipient).sort()).toEqual(['atelier-nord@example.org', 'atelier-sud@example.org']);
  });
});
