import { expect, test } from '@playwright/test';

import { act, ADMIN, apiAs, CAMILLE, emails, findTool, login, NOAH, snapshot, synced, toolState } from './helpers.ts';

test.describe('parcours : comptes et connexion', () => {
  test('mauvais mot de passe refusé, bon mot de passe accepté, session conservée', async ({ page }) => {
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
    await page.getByTestId('email').fill(CAMILLE);
    await page.getByTestId('password').fill('pas-le-bon');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('form-error')).toContainText('incorrect');

    await login(page, CAMILLE);
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
  });

  test('un lien de fiche ouvert sans être connecté mène à la fiche après connexion', async ({ page, baseURL }) => {
    const api = await apiAs(baseURL as string, CAMILLE);
    const tool = findTool(await snapshot(api), 'Niveau à bulle 60 cm', 'Site Est/Local technique/Tableau 1');
    // Adresse telle qu'imprimée dans un QR en majuscules.
    await page.goto(`/T/${tool.code}`);
    await page.getByTestId('email').fill(CAMILLE);
    await page.getByTestId('password').fill('demo-e2e-secret');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('tool-code')).toHaveText(tool.code);

    // Le geste fait depuis cette fiche ramène à la liste de l'application, pas à la page d'avant
    // (ici, la page vide sur laquelle l'onglet s'était ouvert), et il est bien enregistré.
    await page.getByTestId('take').click();
    await expect(page).toHaveURL(/localhost:\d+\/$/);
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await synced(page);
    expect((await toolState(api, tool.id)).holderId).not.toBeNull();
    await act(api, { type: 'return', toolId: tool.id });
  });

  test('première fois : demander un compte, être validé par un admin, choisir son mot de passe, se connecter', async ({ page, browser, baseURL }) => {
    const email = `nouveau-${Date.now()}@example.org`;

    // La personne fait sa demande depuis l'écran de connexion.
    await page.goto('/login');
    await page.getByRole('link', { name: 'Demander un compte' }).click();
    await page.getByTestId('name').fill('Nouveau Venu');
    await page.getByTestId('email').fill(email);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('register-done')).toBeVisible();

    // L'admin, sur son ordinateur, voit la demande et la valide.
    const adminContext = await browser.newContext({ baseURL, viewport: { width: 1280, height: 800 } });
    const adminPage = await adminContext.newPage();
    await login(adminPage, ADMIN.email, ADMIN.password);
    await adminPage.goto('/admin/users');
    const row = adminPage.locator(`[data-testid="user-row"][data-email="${email}"]`);
    await expect(row).toContainText('À valider');
    await row.getByTestId('approve').click();
    await expect(row).toContainText('Actif');
    await expect(row).toContainText('pas encore choisi');

    // Le lien de mot de passe part à l'adresse donnée (ici, mode démo : l'admin le retrouve dans les mails).
    await adminPage.goto('/admin/emails');
    const mail = adminPage.locator(`[data-testid="email-row"][data-recipient="${email}"]`);
    await mail.click();
    const body = (await mail.getByTestId('email-body').textContent()) as string;
    const link = new URL(/https?:\/\/\S+\/reset\/\S+/.exec(body)?.[0] as string);
    await adminContext.close();

    // La personne ouvre le lien, choisit son mot de passe, et se connecte une fois pour toutes.
    await page.goto(link.pathname + link.search);
    await expect(page.getByText('Bienvenue')).toBeVisible();
    await page.getByTestId('password').fill('motdepasse-solide');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('reset-done')).toBeVisible();
    await login(page, email, 'motdepasse-solide');
    await expect(page.getByTestId('tool-row').first()).toBeVisible();

    // Fermer et rouvrir l'appli : toujours connecté.
    await page.reload();
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    const api = await apiAs(baseURL as string, email, 'motdepasse-solide');
    expect((await api.get('/api/auth/me')).ok()).toBeTruthy();
  });

  test('mot de passe oublié : le lien reçu par mail permet d’en choisir un nouveau', async ({ page, baseURL }) => {
    const admin = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
    const email = `oubli-${Date.now()}@example.org`;
    const created = await admin.post('/api/admin/users', { data: { name: 'Tête en l’air', email, role: 'tech' } });
    expect(created.ok()).toBeTruthy();

    // Premier lien : l'invitation, pour choisir son mot de passe.
    const invite = (await emails(admin)).find((mail) => mail.kind === 'invite' && mail.recipient === email);
    const inviteLink = /https?:\/\/\S+\/reset\/\S+/.exec(invite?.body ?? '')?.[0] as string;
    await page.goto(new URL(inviteLink).pathname + new URL(inviteLink).search);
    await page.getByTestId('password').fill('premier-mot-de-passe');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('reset-done')).toBeVisible();

    // Puis l'oubli.
    await page.goto('/forgot');
    await page.getByTestId('email').fill(email);
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('forgot-done')).toBeVisible();
    const reset = (await emails(admin)).find((mail) => mail.kind === 'reset' && mail.recipient === email);
    const resetLink = /https?:\/\/\S+\/reset\/\S+/.exec(reset?.body ?? '')?.[0] as string;
    await page.goto(new URL(resetLink).pathname);
    await page.getByTestId('password').fill('second-mot-de-passe');
    await page.getByTestId('submit').click();
    await expect(page.getByTestId('reset-done')).toBeVisible();

    await login(page, email, 'second-mot-de-passe');
    // Le lien ne sert qu'une fois.
    const again = await admin.post('/api/auth/reset', { data: { token: new URL(resetLink).pathname.split('/').pop(), password: 'troisieme-essai' } });
    expect(again.status()).toBe(400);
  });

  test('geste fait hors réseau puis session expirée : on se reconnecte, on revient au même endroit, le geste n’est pas perdu', async ({ page, context, baseURL }) => {
    const api = await apiAs(baseURL as string, CAMILLE);
    const tool = findTool(await snapshot(api), 'Pince coupante', 'Site Est/Local technique/Tableau 1');

    await login(page, CAMILLE);
    await page.getByTestId('search').fill('pince coupante');
    await page.locator(`[data-testid="tool-row"][data-code="${tool.code}"]`).click();
    await expect(page.getByTestId('tool-code')).toHaveText(tool.code);

    // Le geste est fait sans réseau : il attend dans la file.
    await context.setOffline(true);
    await page.getByTestId('take').click();
    await expect(page.getByTestId('sync-badge')).toHaveAttribute('data-pending', '1');
    await expect(page).toHaveURL(/q=pince/);

    // Entre-temps la session disparaît côté serveur (mot de passe changé sur un autre appareil, par exemple).
    await context.clearCookies();
    // Au retour du réseau, l'application tente d'envoyer la file, découvre que la session n'existe plus
    // et ramène d'elle-même à l'écran de connexion.
    await context.setOffline(false);
    await expect(page).toHaveURL(/\/login$/);
    await expect(page.getByText('Ta session a expiré')).toBeVisible();
    expect((await toolState(api, tool.id)).holderId, 'rien n’est encore parti').toBeNull();

    await page.getByTestId('email').fill(CAMILLE);
    await page.getByTestId('password').fill('demo-e2e-secret');
    await page.getByTestId('submit').click();

    // Une fois reconnecté, le geste part de lui-même.
    await synced(page);
    expect((await toolState(api, tool.id)).holderId).not.toBeNull();
    await act(api, { type: 'return', toolId: tool.id });
  });

  test('appareil partagé : quelqu’un d’autre se connecte dans un second onglet, le premier ne reste pas sur l’ancien compte', async ({ page, context }) => {
    await login(page, CAMILLE);
    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('settings-page')).toContainText('camille@example.org');

    // Second onglet du même navigateur (ce qu'ouvre un QR scanné avec l'appareil photo).
    const second = await context.newPage();
    await second.goto('/settings');
    await expect(second.getByTestId('settings-page')).toContainText('camille@example.org');
    await second.getByTestId('logout').click();
    await expect(second).toHaveURL(/\/login$/);
    // Le premier onglet a suivi la déconnexion.
    await expect(page).toHaveURL(/\/login$/);

    await login(second, NOAH);
    // Et il suit aussi la nouvelle connexion : il n'affiche jamais Camille sur la session de Noah.
    await expect(page.getByTestId('sync-badge')).toBeVisible();
    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('settings-page')).toContainText('noah@example.org');
    await second.close();
  });

  test('se déconnecter sans réseau : l’appareil est libéré tout de suite, et la session est fermée au retour du réseau', async ({ page, context }) => {
    await login(page, NOAH);
    await expect.poll(() => page.evaluate(() => navigator.serviceWorker.controller !== null)).toBeTruthy();
    await page.getByTestId('nav-settings').click();

    await context.setOffline(true);
    await page.getByTestId('logout').click();
    // Écran de connexion immédiat, sans attendre une requête qui ne peut pas aboutir.
    await expect(page).toHaveURL(/\/login$/, { timeout: 3000 });

    // Fermer et rouvrir l'appli, toujours sans réseau : personne n'est reconnecté.
    await page.reload();
    await expect(page.getByTestId('email')).toBeVisible();

    // Le cookie existe encore, mais dès que le réseau revient la session est fermée côté serveur,
    // et rouvrir l'appli ne reconnecte pas la personne précédente.
    await context.setOffline(false);
    await expect.poll(async () => (await page.request.get('/api/auth/me')).status(), { timeout: 15_000 }).toBe(401);
    await page.reload();
    await expect(page.getByTestId('email')).toBeVisible();
  });

  test('changement de langue', async ({ page }) => {
    await login(page, CAMILLE);
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('language').click();
    await page.getByRole('option', { name: 'English' }).click();
    await expect(page.getByTestId('logout')).toHaveText(/Sign out/);
    await page.getByTestId('language').click();
    await page.getByRole('option', { name: 'Français' }).click();
    await expect(page.getByTestId('logout')).toHaveText(/Se déconnecter/);
  });
});
