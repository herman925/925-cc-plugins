import {test, expect} from '@playwright/test';
import {stockFixture} from '../stock-bot-fixture.mjs';

test('public plugin panel creates, starts and reopens a pinned bot roster through owner handoff',async({page})=>{
  const fixture=await stockFixture();
  try {
    const handler=fixture.panel();
    await page.exposeFunction('fixturePanelRequest',(name,input)=>{
      expect(name).toBe('botRoster');
      return handler(input);
    });
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'platform',{get:()=> 'Win32'});
      window.orca={plugin:{request:(name,input)=>window.fixturePanelRequest(name,input)}};
    });
    await page.goto('/panel.html');
    await page.getByRole('button',{name:'New team',exact:true}).click();
    await page.getByLabel('Workers per lead').selectOption('1');
    await page.getByText('Orca bot seats',{exact:true}).click();
    await page.getByRole('button',{name:'Find Orca bots'}).click();
    const seats=page.locator('[data-bot-seat]');
    for(const [i,label] of ['Raven · This computer','Raven · Remote'].entries()){
      const seat=seats.nth(i);
      await seat.selectOption(await seat.locator('option').filter({hasText:label}).getAttribute('value'));
    }
    await page.getByRole('button',{name:'Launch team',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Apply this role in Orca'})).toBeVisible();
    await expect(page.locator('textarea[readonly]')).toHaveValue(/assignmentRole/);
    await expect(page.locator('.roster')).toContainText('Readiness unknown');
    await page.reload();
    await page.getByRole('button',{name:'View Worker-1’s role instructions'}).last().click();
    await expect(page.locator('textarea[readonly]')).toHaveValue(/You have no direct reports/);
    await page.getByRole('button',{name:'Edit roster'}).click();
    await expect(page.locator('[data-bot-seat]').nth(1).locator('option:checked')).toContainText('Raven · Remote');
  } finally {await fixture.close();}
});

