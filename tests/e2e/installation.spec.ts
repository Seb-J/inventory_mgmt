import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';

import { CAMILLE, login, snapshot, apiAs } from './helpers.ts';

/**
 * Le navigateur de test n'annonce jamais de lui-même que l'application est installable : on envoie
 * l'événement que Chrome envoie sur Android, avec une fausse fenêtre d'installation.
 */
async function offerInstall(page: Page, outcome: 'accepted' | 'dismissed' = 'accepted'): Promise<void> {
  await page.evaluate((result) => {
    const event = new Event('beforeinstallprompt', { cancelable: true });
    Object.assign(event, {
      prompt: () => {
        const w = window as unknown as { installPrompts?: number };
        w.installPrompts = (w.installPrompts ?? 0) + 1;
        return Promise.resolve();
      },
      userChoice: Promise.resolve({ outcome: result }),
    });
    window.dispatchEvent(event);
  }, outcome);
}

function prompts(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { installPrompts?: number }).installPrompts ?? 0);
}

test.describe('installer l’application', () => {
  test('Android : la proposition apparaît sur la liste et installe en un geste', async ({ page, baseURL }) => {
    await login(page, CAMILLE);
    const popup = page.getByTestId('install-prompt');
    // Tant que le navigateur ne dit pas que c'est possible, rien n'est proposé.
    await expect(popup).toHaveCount(0);

    await offerInstall(page);
    await expect(popup).toBeVisible();
    await expect(popup).toHaveAttribute('data-mode', 'prompt');
    await expect(popup).toContainText('Installer l’application');

    // Jamais par-dessus une fiche (où se trouve « Je prends ») ni par-dessus le scanner.
    const api = await apiAs(baseURL as string, CAMILLE);
    const tool = (await snapshot(api)).tools[0];
    await api.dispose();
    await page.goto(`/t/${tool?.code}`);
    await expect(page.getByTestId('tool-sheet')).toBeVisible();
    await expect(popup).toHaveCount(0);

    await page.goto('/');
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await offerInstall(page);
    await expect(popup).toBeVisible();
    // La carte ne recouvre pas la barre du bas.
    const card = await popup.boundingBox();
    const nav = await page.getByTestId('nav-/scan').boundingBox();
    expect((card?.y ?? 0) + (card?.height ?? 0)).toBeLessThanOrEqual(nav?.y ?? 0);

    await page.getByTestId('install-accept').click();
    await expect(popup).toHaveCount(0);
    expect(await prompts(page)).toBe(1);

    // Une fois installée, plus rien n'est proposé, ni ici ni dans les réglages.
    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await expect(page.getByTestId('settings-install')).toHaveCount(0);
    await expect(page.getByTestId('settings-install-hint')).toHaveCount(0);
  });

  test('« Plus tard » : la proposition se tait deux semaines, l’installation reste dans les réglages', async ({ page }) => {
    await login(page, CAMILLE);
    const popup = page.getByTestId('install-prompt');
    await offerInstall(page);
    await expect(popup).toBeVisible();
    await page.getByTestId('install-later').click();
    await expect(popup).toHaveCount(0);

    // Elle ne revient ni en naviguant, ni au prochain lancement.
    await page.reload();
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await offerInstall(page);
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await expect(popup).toHaveCount(0);

    // Mais l'installation reste à portée de main.
    await page.getByTestId('nav-settings').click();
    await page.getByTestId('settings-install').click();
    expect(await prompts(page)).toBe(1);
    await expect(page.getByTestId('settings-install')).toHaveCount(0);
  });

  test('fenêtre du navigateur refusée : pas de relance immédiate, retour deux semaines plus tard', async ({ page }) => {
    await login(page, CAMILLE);
    const popup = page.getByTestId('install-prompt');
    await offerInstall(page, 'dismissed');
    await page.getByTestId('install-accept').click();
    await expect(popup).toHaveCount(0);
    expect(await prompts(page)).toBe(1);

    // Le navigateur renvoie aussitôt une nouvelle offre : on n'insiste pas.
    await offerInstall(page);
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await expect(popup).toHaveCount(0);

    // Quinze jours plus tard, la proposition revient.
    await page.evaluate(() => localStorage.setItem('outils.install.dismissedAt', String(Date.now() - 15 * 24 * 3600 * 1000)));
    await page.reload();
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await offerInstall(page);
    await expect(popup).toBeVisible();
  });

  test('application déjà installée : aucune proposition', async ({ page }) => {
    // Lancée depuis l'écran d'accueil, l'application tourne en mode « standalone ».
    await page.addInitScript(() => {
      const original = window.matchMedia.bind(window);
      window.matchMedia = (query: string) =>
        query === '(display-mode: standalone)' ? ({ ...original(query), matches: true, addEventListener() {}, removeEventListener() {} } as MediaQueryList) : original(query);
    });
    await login(page, CAMILLE);
    await offerInstall(page);
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await expect(page.getByTestId('install-prompt')).toHaveCount(0);
    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('settings-page')).toBeVisible();
    await expect(page.getByTestId('settings-install')).toHaveCount(0);
    await expect(page.getByTestId('settings-install-hint')).toHaveCount(0);
  });
});

test.describe('installer l’application sur iPhone', () => {
  test.use({
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1',
  });

  test('iPhone : pas de bouton d’installation, mais la marche à suivre', async ({ page }) => {
    await login(page, CAMILLE);
    const popup = page.getByTestId('install-prompt');
    await expect(popup).toBeVisible();
    await expect(popup).toHaveAttribute('data-mode', 'ios');
    await expect(popup).toContainText('Partager');
    await expect(popup).toContainText('Sur l’écran d’accueil');
    await expect(page.getByTestId('install-accept')).toHaveCount(0);

    await page.getByTestId('install-later').click();
    await expect(popup).toHaveCount(0);
    await page.reload();
    await expect(page.getByTestId('tool-row').first()).toBeVisible();
    await expect(popup).toHaveCount(0);

    // La consigne reste lisible dans les réglages.
    await page.getByTestId('nav-settings').click();
    await expect(page.getByTestId('settings-install-hint')).toContainText('Partager');
  });
});
