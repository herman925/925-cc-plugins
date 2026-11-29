import {expect,test} from '@playwright/test';
export const panel=page=>page.frameLocator('#panel');
// Multi-member launches intentionally wait 10.1 seconds between admissions. Allow host and
// browser scheduling time in addition to that minimum, including on a loaded Windows runner.
export function managedLaunchWait(){test.setTimeout(Math.max(test.info().timeout,100000));return {timeout:75000};}
export async function launchTeam(page,{mode='',workersCLI}={}){
 const wait=managedLaunchWait();
 await page.goto('/'+(mode?'?mode='+mode:''));const ui=panel(page);
 await ui.getByRole('button',{name:'New team',exact:true}).click();await ui.getByLabel('Team name',{exact:true}).fill('Squad');
 if(workersCLI)await ui.getByLabel('Workers CLI',{exact:true}).selectOption(workersCLI);
 await ui.getByRole('button',{name:'Launch team',exact:true}).click();
 await expect(ui.locator('#app')).toHaveAttribute('aria-busy','false',wait);return ui;
}
export const snapshot=page=>page.evaluate(async()=>{const r=await fetch('/rpc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fixtureId:localStorage.getItem('fixtureId'),mode:new URLSearchParams(location.search).get('mode'),message:{protocol:1,commandId:'team.control',args:{op:'load'}}})});return (await r.json()).value.value;});
