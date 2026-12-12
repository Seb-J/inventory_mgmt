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
  await page.getByTestId('transfer-date').fill('2027-01-15');
  await page.getByTestId('transfer-remark').fill('Pour le chantier de vendredi');
  await page.getByTestId('transfer-submit').click();
  await synced(page);
  await expect(button).toHaveAttribute('data-state', 'requested');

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

  await op('start');
  expect((await toolState(api, tool.id)).locationId, 'pas encore arrivé').toBe(tool.locationId);
  await op('complete');
  const after = await toolState(api, tool.id);
  expect(after.locationId).toBe(destination);

  await page.reload();
  await synced(page);
  await expect(button).toHaveAttribute('data-state', 'none');
  await expect(page.getByTestId('tool-sheet')).toContainText('Site Sud');
  await expect(page.getByTestId('timeline')).toContainText('Arrivé');
});
