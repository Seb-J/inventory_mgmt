import { expect, test } from '@playwright/test';

import { ADMIN, apiAs, CAMILLE, emails, findTool, locationId, login, snapshot, synced, toolState } from './helpers.ts';

test('transfert : demande sur téléphone, puis validé, en route et arrivé côté admin', async ({ page, baseURL }) => {
  const api = await apiAs(baseURL as string, CAMILLE);
  const admin = await apiAs(baseURL as string, ADMIN.email, ADMIN.password);
  const snap = await snapshot(api);
  const tool = findTool(snap, 'Sertisseuse', 'Site Nord/Atelier/Outils mutualisés');
  const destination = locationId(snap, 'Site Sud/Atelier');

  await login(page, CAMILLE);
  await page.goto(`/t/${tool.code}`);
  const button = page.getByTestId('transfer-button');
  await expect(button).toHaveAttribute('data-state', 'none');
  await button.click();
  await page.getByTestId('transfer-destination').click();
  // « Site Sud › Atelier » contient un tableau : l'application demande si on peut être plus précis.
  await page.getByRole('option', { name: 'Atelier' }).last().click();
  await page.getByRole('button', { name: 'Garder ce niveau' }).click();
  // Le niveau est retenu, et la liste des lieux ne se rouvre pas par-dessus la suite du formulaire.
  await expect(page.getByTestId('transfer-destination')).toHaveValue('Site Sud › Atelier');
  await expect(page.getByRole('listbox')).toBeHidden();
  await page.getByTestId('transfer-date').fill('2027-01-15');
  await page.getByTestId('transfer-remark').fill('Pour le chantier de vendredi');
  await page.getByTestId('transfer-submit').click();
  await synced(page);
  await expect(button).toHaveAttribute('data-state', 'requested');
  const background = (locator: typeof button): Promise<string> => locator.evaluate((el) => getComputedStyle(el).backgroundColor);
  const red = await background(button);

  const mail = (await emails(admin)).find((m) => m.kind === 'transfer_requested' && m.body.includes(tool.code));
  expect(mail?.body).toContain('15/01/2027');
  expect(mail?.body).toContain('Pour le chantier de vendredi');

  const list = (await (await admin.get('/api/admin/transfers')).json()) as Array<{ id: string; toolId: string; state: string }>;
  const transfer = list.find((t) => t.toolId === tool.id && t.state === 'requested');
  expect(transfer).toBeTruthy();
  const op = async (type: string): Promise<void> => {
    const response = await admin.post('/api/admin/transfers/op', { data: { ids: [transfer?.id], op: { type } } });
    expect(response.ok(), type).toBeTruthy();
  };

  // Prendre un outil réservé affiche l'avertissement de transfert.
  await page.getByTestId('take').click();
  await expect(page.getByRole('dialog')).toContainText('Site Sud');
  await page.getByRole('button', { name: 'Annuler' }).click();

  await op('approve');
  await page.getByTestId('sync-badge').click();
  await page.getByTestId('sync-now').click();
  await synced(page);
  await page.goBack();
  await expect(button).toHaveAttribute('data-state', 'approved');
  // Validé, mais pas encore arrivé : le bouton dit « validé » et reste rouge. Le vert est dans le détail.
  await expect(button).toHaveText('Transfert validé');
  expect(await background(button)).toBe(red);
  await button.click();
  const stateBadge = page.getByTestId('transfer-state');
  await expect(stateBadge).toHaveText('validé');
  expect(await background(stateBadge)).not.toBe(red);
  await page.keyboard.press('Escape');
  await expect(stateBadge).toBeHidden();

  await op('start');
  expect((await toolState(api, tool.id)).locationId, 'pas encore arrivé').toBe(tool.locationId);
  // En route : toujours rouge, jusqu'à l'arrivée.
  await page.reload();
  await synced(page);
  await expect(button).toHaveAttribute('data-state', 'in_transit');
  expect(await background(button)).toBe(red);
  await op('complete');
  const after = await toolState(api, tool.id);
  expect(after.locationId).toBe(destination);

  await page.reload();
  await synced(page);
  await expect(button).toHaveAttribute('data-state', 'none');
  await expect(page.getByTestId('tool-sheet')).toContainText('Site Sud');
  await expect(page.getByTestId('timeline')).toContainText('Arrivé');
});

test('demande de transfert : « Préciser » rouvre la liste pour choisir un emplacement plus fin', async ({ page, baseURL }) => {
  const api = await apiAs(baseURL as string, CAMILLE);
  const tool = findTool(await snapshot(api), 'Multimètre', 'Site Nord/Atelier/Outils mutualisés');
  await login(page, CAMILLE);
  await page.goto(`/t/${tool.code}`);
  await page.getByTestId('transfer-button').click();
  const field = page.getByTestId('transfer-destination');
  await field.click();
  await page.getByRole('option', { name: 'Atelier' }).last().click();
  await page.getByRole('button', { name: 'Préciser' }).click();
  // La liste revient d'elle-même : il reste à choisir le tableau.
  await expect(page.getByRole('listbox')).toBeVisible();
  await page.getByRole('option', { name: 'Tableau 1' }).nth(1).click();
  await expect(field).toHaveValue('Site Sud › Atelier › Tableau 1');
  await expect(page.getByRole('listbox')).toBeHidden();
  // Rien n'est demandé tant que le formulaire n'est pas envoyé.
  await page.getByRole('button', { name: 'Annuler' }).click();
  await expect(page.getByTestId('transfer-button')).toHaveAttribute('data-state', 'none');
});
