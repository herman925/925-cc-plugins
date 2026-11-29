import {test,expect} from '@playwright/test';
import {panel,launchTeam} from './helpers.mjs';

for (const width of [320,960]) test(`native task activity remains readable at ${width}px and never consumes mail`,async({page}) => {
  await page.setViewportSize({width,height:1100});
  const ui = await launchTeam(page,{mode:'roster-activity'});
  const activity = ui.locator('details.work-activity');
  await expect(activity.locator('summary')).toContainText('1 blocked',{timeout:20000});
  await activity.locator('summary').click();
  await expect(activity).toContainText('Recent observation');
  await expect(activity.locator('[data-native-task="task-blocked"]')).toContainText('Declared dependencies: task-evidence');
  await expect(activity).toContainText('Review sources <script>');
  await expect(activity.locator('script,button,input,textarea')).toHaveCount(0);
  await expect(activity.locator('[data-native-task="task-evidence"]')).toContainText('Execution complete');
  await expect(activity).toContainText('still needs the supervisor’s review');
  const spacing = await activity.evaluate(node => ({
    summaryBottom:node.querySelector('summary').getBoundingClientRect().bottom,
    helpTop:node.querySelector(':scope > p').getBoundingClientRect().top,
    headingBottom:node.querySelector('.observation-heading').getBoundingClientRect().bottom,
    timeTop:node.querySelector('.run-observation > p').getBoundingClientRect().top
  }));
  expect(spacing.helpTop).toBeGreaterThanOrEqual(spacing.summaryBottom + 4);
  expect(spacing.timeTop).toBeGreaterThanOrEqual(spacing.headingBottom + 4);
  const polls = await page.evaluate(() => bridgeCalls.filter(c => c.params?.teamWorker?.args?.op === 'rosterStatus').length);
  await activity.locator('summary').focus();
  await expect.poll(() => page.evaluate(() => bridgeCalls.filter(c => c.params?.teamWorker?.args?.op === 'rosterStatus').length),{timeout:10000}).toBeGreaterThan(polls);
  await expect(activity).toHaveAttribute('open','');
  await expect(activity.locator('summary')).toBeFocused();
  const frame = page.frames().find(f => f.url() === 'about:srcdoc');
  expect(await frame.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
  const effects = await page.evaluate(() => bridgeCalls.map(c => c.params?.teamWorker?.args?.op));
  expect(effects.some(op => /answer|ack|decideWork|wakeMember|submitWork|checkWork/.test(op || ''))).toBe(false);
  await activity.screenshot({path:test.info().outputPath(`work-activity-${width}.png`)});
});

test('expired observations stay visible with stale labels and without a current blocked badge',async({page}) => {
  const ui = await launchTeam(page,{mode:'roster-activity'});
  const activity = ui.locator('details.work-activity');
  await expect(activity.locator('summary')).toContainText('1 blocked',{timeout:20000});
  await activity.locator('summary').click();
  await page.route('**/rpc',async route => {
    if(route.request().postDataJSON().message.args?.op !== 'rosterStatus')return route.continue();
    const response = await route.fetch(),body = await response.json();
    for(const work of body.value.value.works || []) {
      for(const run of [work,...work.nativeRuns || []])if(run.snapshot)run.snapshot.observedAt = '2020-01-01T00:00:00Z';
    }
    await route.fulfill({response,json:body});
  });
  await expect(activity).toContainText('Stale observation',{timeout:10000});
  await expect(activity.locator('summary .activity-badge')).toHaveCount(0);
  await expect(activity.locator('[data-native-task="task-blocked"]')).toContainText('Last observed: Blocked');
  await expect(activity).toHaveAttribute('open','');
});

test('a slow host cannot keep the last blocked count looking recent',async({page}) => {
  const ui = await launchTeam(page,{mode:'roster-activity'});
  const activity = ui.locator('details.work-activity');
  await expect(activity.locator('summary')).toContainText('1 blocked',{timeout:20000});
  await activity.locator('summary').click();
  let release;
  const gate = new Promise(resolve => { release = resolve; });
  await page.route('**/rpc',async route => {
    if(route.request().postDataJSON().message.args?.op === 'rosterStatus'){await gate;await route.abort();}
    else await route.continue();
  });
  try {
    await page.clock.install();
    await page.clock.fastForward(31000);
    await expect(activity).toContainText('Stale observation');
    await expect(activity.locator('summary .activity-badge')).toHaveCount(0);
    await expect(activity.locator('[data-native-task="task-blocked"]')).toContainText('Last observed: Blocked');
  } finally { release(); }
});
