import {test, expect} from '@playwright/test';
import {stockFixture} from '../stock-bot-fixture.mjs';

test('Windows Settings settles without a saved roster and contains Claude context errors',async({page})=>{
  const fixture=await stockFixture();
  try {
    const handler=fixture.panel();
    let statusError;
    await page.exposeFunction('fixturePanelRequest',(_name,input)=>{
      if(input.op==='claudeContext' && statusError) throw Error(statusError);
      return handler(input);
    });
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'platform',{get:()=> 'Win32'});
      window.orca={plugin:{request:(name,input)=>window.fixturePanelRequest(name,input)}};
    });
    await page.goto('/panel.html');
    const settings=page.getByRole('button',{name:'Settings',exact:true});
    const roster=page.getByRole('button',{name:'Roster',exact:true});
    const context=page.getByRole('region',{name:'Claude context',exact:true});
    await settings.click();
    await expect(context).toContainText('Claude context connection is unavailable on this Orca desktop.');
    await expect(context.getByRole('button')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await roster.click();
    await expect(page.getByRole('heading',{name:'No teams in this project'})).toBeVisible();

    statusError='Claude context request timed out.';
    await settings.click();
    await expect(context.getByRole('alert')).toContainText(statusError);
    await expect(context).not.toContainText('Checking Claude context connection');
    await roster.click();
    await expect(page.getByRole('alert')).toHaveCount(0);

    statusError=undefined;
    await settings.click();
    await expect(context).toContainText('Claude context connection is unavailable on this Orca desktop.');
    await expect(page.getByRole('alert')).toHaveCount(0);
  } finally {await fixture.close();}
});

test('public plugin panel creates, starts and reopens a pinned bot roster through owner handoff',async({page})=>{
  const fixture=await stockFixture();
  try {
    const handler=fixture.panel();
    const observed=[];
    const navigations=[];
    let pairingRevision=4,connected=true;
    await page.exposeFunction('fixturePanelRequest',(name,input)=>{
      expect(name).toBe('botRoster');
      return handler(input).then(value=>{observed.push(input.op);return value;});
    });
    await page.exposeFunction('fixtureOpenSettings',async (name,target)=>{
      expect(name).toBe('bots.openSettings');
      if(target.environmentId && target.pairingRevision!==pairingRevision) throw Error('The saved Orca pairing changed.');
      if(target.environmentId && !connected) throw Error('The bot’s host is disconnected.');
      navigations.push(target);
      return {opened:true};
    });
    await page.addInitScript(()=>{
      Object.defineProperty(navigator,'platform',{get:()=> 'Win32'});
      window.orca={plugin:{request:(name,input)=>window.fixturePanelRequest(name,input)},host:{
        has:method=>method==='bots.openSettings' && sessionStorage.getItem('settings-supported')==='yes',
        call:(name,target)=>window.fixtureOpenSettings(name,target)
      }};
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
    await page.getByRole('button',{name:'Save roster',exact:true}).click();
    await expect(page.getByRole('heading',{name:'Apply this role in Orca'})).toBeVisible();
    await expect(page.locator('textarea[readonly]')).toHaveValue(/assignmentRole/);
    await expect(page.locator('.roster')).toContainText('Readiness unknown');
    const settings=page.getByRole('button',{name:'Open bot settings',exact:true});
    await expect(settings.first()).toBeDisabled();
    await expect(page.getByText('This Orca desktop does not support opening bot settings from the roster.',{exact:true})).toBeVisible();
    await page.getByRole('button',{name:'Settings',exact:true}).click();
    await expect(page.getByRole('region',{name:'Claude context',exact:true})).toContainText('Claude context connection is unavailable on this Orca desktop.');
    await expect(page.getByRole('region',{name:'Manual history cleanup'})).toContainText('No accepted history yet.');
    await page.getByLabel('Show organisation tree').uncheck();
    await page.getByRole('button',{name:'Roster',exact:true}).click();
    await expect(page.locator('.roster tbody tr')).toHaveCount(2);
    await expect(page.locator('.organisation')).toHaveCount(0);
    await expect(page.getByRole('alert')).toHaveCount(0);
    await expect(settings.first()).toBeDisabled();
    await page.reload();
    await page.getByRole('button',{name:'View Worker-1’s role instructions'}).last().click();
    const instructions=page.locator('textarea[readonly]');
    await expect(instructions).toHaveValue(/You have no direct reports/);
    await instructions.focus();
    const polls=observed.filter(op=>op==='rosterStatus').length;
    await page.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));
    await expect.poll(()=>observed.filter(op=>op==='rosterStatus').length).toBeGreaterThan(polls);
    await expect(instructions).toBeFocused();
    await page.getByRole('button',{name:'Edit roster'}).click();
    await expect(page.locator('[data-bot-seat]').nth(1).locator('option:checked')).toContainText('Raven · Remote');

    fixture.rename('Nightjar');
    await page.evaluate(()=>sessionStorage.setItem('settings-supported','yes'));
    await page.reload();
    await settings.first().click();
    await expect(settings.first()).toBeEnabled();
    await settings.last().click();
    await expect(settings.last()).toBeEnabled();
    expect(navigations).toEqual([
      {botId:'bot',installationId:fixture.local,workspaceId:'identity:current'},
      {botId:'bot',installationId:fixture.remote,workspaceId:'identity:current',environmentId:'pair',pairingRevision:4}
    ]);
    connected=false;
    await settings.last().click();
    await expect(page.getByRole('alert')).toContainText('host is disconnected');
    connected=true;
    pairingRevision++;
    await settings.last().click();
    await expect(page.getByRole('alert')).toContainText('pairing changed');
    expect(navigations).toHaveLength(2);
  } finally {await fixture.close();}
});
