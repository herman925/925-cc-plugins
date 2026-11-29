import test from 'node:test';
import assert from 'node:assert/strict';

import {randomUUID} from 'node:crypto';
import {stockFixture} from './stock-bot-fixture.mjs';
import {DEFAULT_FORM} from '../src/team.mjs';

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
  fixture.rePair();
  await assert.rejects(reopened({op:'openBot',params:{...seat,memberId:worker.id,configVersion:2}}),/unavailable/);
  assert.ok(commands.every(args=>!args.includes('send')&&!args.includes('launch')));
});

