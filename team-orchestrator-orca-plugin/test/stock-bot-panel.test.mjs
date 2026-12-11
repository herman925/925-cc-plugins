import test from 'node:test';
import assert from 'node:assert/strict';

import {randomUUID} from 'node:crypto';
import {stockFixture} from './stock-bot-fixture.mjs';
import {DEFAULT_FORM} from '../src/team.mjs';

test('public Claude context status needs no workspace or bot seat and refuses configuration',async t=>{
  const fixture=await stockFixture();
  t.after(fixture.close);
  const run=fixture.panel();
  const detail='Claude context connection is unavailable on this Orca desktop.';
  assert.deepEqual(await run({op:'claudeContext'}),{supported:false,enabled:false,detail});
  await assert.rejects(run({op:'claudeContext',params:{enabled:true}}),{message:detail});
  await assert.rejects(run({op:'claudeContext',params:{enabled:false}}),{message:detail});
  assert.deepEqual(fixture.commands,[]);
});

test('public panel persists a mixed-host roster, role handoff, membership edits and separate team membership',async t=>{
  const fixture=await stockFixture();
  const {panel,local,remote,commands}=fixture;
  t.after(fixture.close);
  const run=panel();
  const scope=await run({op:'context'});
  const {bots}=await run({op:'discoverBots'});
  assert.equal(bots.length,4);
  const localBot=bots.find(row=>row.bot.hostId===local && row.bot.botId==='bot').bot;
  const serverBot=bots.find(row=>row.bot.hostId===remote && row.bot.botId==='bot').bot;
  const other=bots.find(row=>row.bot.hostId===remote && row.bot.botId==='second').bot;
  const form={...DEFAULT_FORM,name:'Crew',structure:'team',levels:2,fan:1,bots:{'member-1':localBot,'member-2':serverBot}};
  const create={op:'createTeam',params:{form,selectionToken:scope.selectionToken,expectedRevision:0,requestId:randomUUID()}};
  const first=(await run(create)).value;
  const team=first.teams[0],head=team.members[0],worker=team.members[1];
  assert.equal(head.bot.hostId,local);
  assert.equal(worker.bot.hostId,remote);
  assert.deepEqual((await run(create)).value,first);
  const reopened=panel();
  const seat={teamId:team.id,memberId:head.id,configVersion:1};
  const handoff=await reopened({op:'openBot',params:seat});
  assert.equal(handoff.status,'owner-handoff');
  assert.match(handoff.brief,/assignmentRole/);
  assert.equal(handoff.chatId,head.bot.chatId);
  assert.deepEqual((await reopened({op:'botActivity',params:seat})).rows,[]);
  const duplicate={...create,params:{...create.params,form:{...form,name:'Other Team'},expectedRevision:first.revision,requestId:randomUUID()}};
  const both=(await run(duplicate)).value;
  assert.equal(both.teams.length,2);
  const edit={teamId:team.id,configVersion:1,expectedRevision:both.revision,requestId:randomUUID(),changes:{[worker.id]:other}};
  const edited=(await reopened({op:'updateBotRoster',params:edit})).value;
  assert.equal(edited.teams[0].members[1].roleVersion,2);
  assert.equal(edited.teams[1].members[1].bot.botId,'bot');
  await assert.rejects(reopened({op:'openBot',params:seat}),/current bot seat/);
  fixture.rename('Nightjar');
  const sameSeat={...seat,configVersion:2};
  const renamed=await reopened({op:'openBot',params:sameSeat});
  assert.match(renamed.destination,/Nightjar/);
  assert.equal(renamed.chatId,handoff.chatId);
  const catalog=await reopened({op:'discoverBots'});
  const binding=catalog.bots.find(row=>row.bot.hostId===local && row.bot.botId===head.bot.botId).bot;
  const refreshed=(await reopened({op:'updateBotRoster',params:{...edit,requestId:randomUUID(),expectedRevision:edited.revision,configVersion:2,changes:{[head.id]:binding}}})).value.teams[0];
  assert.equal(refreshed.members[0].roleVersion,head.roleVersion);
  assert.equal(refreshed.members[0].bot.name,'Nightjar');
  const mixedForm={...form,name:'Retained agent seat',bots:{'member-1':binding}};
  const mixed=(await run({op:'createTeam',params:{...create.params,form:mixedForm,expectedRevision:(await run({op:'load'})).value.revision,requestId:randomUUID()}})).value.teams.at(-1);
  assert.equal(mixed.members[1].bot,undefined);
  assert.equal(mixed.launch,undefined);
  assert.match((await run({op:'openBot',params:{teamId:mixed.id,memberId:mixed.members[0].id,configVersion:1}})).brief,/no verified mail address/);
  fixture.rePair();
  await assert.rejects(reopened({op:'openBot',params:{...seat,memberId:worker.id,configVersion:3}}),/unavailable/);
  assert.ok(commands.every(args=>!args.includes('send')&&!args.includes('launch')));
});

test('Settings navigation resolves the current saved seat without names, chats or caller-supplied bot identity',async t=>{
  const fixture=await stockFixture();
  t.after(fixture.close);
  const run=fixture.panel();
  const scope=await run({op:'context'});
  const {bots}=await run({op:'discoverBots'});
  const [local,paired]=[fixture.local,fixture.remote].map(host=>bots.find(row=>row.bot.hostId===host&&row.bot.botId==='bot').bot);
  const form={...DEFAULT_FORM,name:'Crew',structure:'team',levels:2,fan:1,bots:{'member-1':local,'member-2':paired}};
  const {value}=await run({op:'createTeam',params:{form,selectionToken:scope.selectionToken,expectedRevision:0,requestId:randomUUID()}});
  const [team]=value.teams;
  const resolve=(member,changes)=>run({op:'botSettingsTarget',params:{teamId:team.id,memberId:member.id,configVersion:team.configVersion,workspaceKey:scope.workspaceKey,...changes}});

  fixture.rename('Nightjar');
  fixture.commands.length=0;
  const target={workspaceId:'identity:current',botId:'bot'};
  assert.deepEqual(await resolve(team.members[0],{botId:'second',installationId:fixture.remote}),{...target,installationId:fixture.local});
  assert.deepEqual(await resolve(team.members[1]),{...target,installationId:fixture.remote,environmentId:'pair',pairingRevision:4});
  assert.deepEqual(fixture.commands.map(args=>args.slice(0,2)),[['worktree','show'],['worktree','show']]);

  await assert.rejects(resolve(team.members[0],{configVersion:0}),/current bot seat/);
  await assert.rejects(resolve(team.members[0],{workspaceKey:'another'}),/active workspace changed/);
  fixture.moveFocusAfterShow('identity:other');
  await assert.rejects(resolve(team.members[0]),/active workspace changed/);
});
