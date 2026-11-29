import {test,expect} from '@playwright/test';
import {panel,snapshot} from './helpers.mjs';

for(const remoteHead of [false,true]) test('selected '+(remoteHead?'paired':'local')+' Head coordinates a mixed bot team', async({page})=>{
  const ui=panel(page);
  await page.goto('/?mode=bot-mail');
  await ui.getByRole('button',{name:'New team',exact:true}).click();
  await ui.getByLabel('Leads',{exact:true}).selectOption('2');
  await ui.getByLabel('Workers per lead').selectOption('1');
  await ui.getByText('Orca bot seats',{exact:true}).click();
  await ui.getByRole('button',{name:'Find Orca bots'}).click();
  const first=remoteHead?'server':'desk',second=remoteHead?'desk':'server';
  const choices=[first+' Head',second+' Lead',first+' Lead',first+' Worker',second+' Worker'];
  for(const [i,name] of choices.entries()){
    const select=ui.locator('[data-bot-seat]').nth(i);
    const value=await select.locator('option').filter({hasText:name}).getAttribute('value');
    await select.selectOption(value);
  }
  await ui.getByRole('button',{name:'Launch team',exact:true}).click();
  await expect(ui.getByRole('heading',{name:'Team roster'})).toBeVisible();
  let team=(await snapshot(page)).teams[0];
  expect(team.members.map(row=>row.bot.name)).toEqual(choices);
  expect(Object.values(team.botRoles).every(row=>row.state==='recorded')).toBe(true);
  expect(team.launch).toBeUndefined();
  await page.reload();
  await ui.locator('tr[data-member-row]').first().getByRole('button',{name:'Open Head’s session'}).click();
  for(const seat of team.members.keys()) {
    await ui.locator('tr[data-member-row]').nth(seat).getByRole('button',{name:'Check mail'}).click();
    await expect(ui.locator('tr[data-member-row]').nth(seat)).toContainText('accepted by direct manager');
  }
  await ui.getByRole('button',{name:'Edit roster'}).click();
  const edit=ui.locator('[data-bot-seat]').last();
  const replacement=second+' Head';
  await edit.selectOption(await edit.locator('option').filter({hasText:replacement}).getAttribute('value'));
  await ui.getByRole('button',{name:'Save roster'}).click();
  await expect(ui.getByText('Roster saved.')).toBeVisible();
  await page.reload();
  const edited=(await snapshot(page)).teams[0];
  expect(edited.members.at(-1).id).toBe(team.members.at(-1).id);
  expect(edited.members.at(-1).roleVersion).toBe(2);
  expect(edited.members.at(-1).bot.name).toBe(replacement);
  expect(edited.configVersion).toBe(2);
  await expect(ui.getByRole('button',{name:'Edit roster'})).toBeVisible();
});
