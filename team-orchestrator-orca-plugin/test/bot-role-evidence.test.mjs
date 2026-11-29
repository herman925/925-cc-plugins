import test from 'node:test';
import assert from 'node:assert/strict';
import {botActivity} from '../src/local/bot-activity.mjs';
import {mediateBot} from '../src/local/bot-operations.mjs';
import {stockBotMail} from '../src/local/stock-bot-mail.mjs';
import {mailRoute} from '../src/bot-members.mjs';

const bot = id=>({route:'local',hostId:'desk',hostName:'Desk',botId:id,name:id,chatId:id,home:true});
const manager={id:'head',name:'Head',role:'head',bot:bot('head')};
const child={id:'worker',name:'Worker',role:'worker',boss:'head',bot:bot('worker')};
const team={id:'team',configVersion:1,name:'Demo',purpose:'Test',members:[manager,child]};
const address=id=>'orca_session_id:'+id;
const subject='TEAM/team/1/worker/';
const ask=(id,from,to,tail)=>({id,type:'question',subject:subject+tail,from_handle:address(from),to_handle:address(to)});
const reply=(id,request,from,to,body)=>({id,type:'status',subject:'Answer',from_handle:address(from),to_handle:address(to),thread_id:request,body,payload:JSON.stringify({requestId:request,botAnswer:{}})});

test('a review requires the direct manager, exact native answer and original assignment',async()=>{
  const assignment=ask('msg_1','head','worker','assign/attempt');
  const result=reply('msg_2','msg_1','worker','head','Unit tests passed');
  const review=ask('msg_3','worker','head','review/msg_1');
  const decision=reply('msg_4','msg_3','head','worker','ACCEPT msg_2 Tests examined');
  const boxes={head:[result,review],worker:[assignment,decision]};
  const outcomes={msg_1:{chatId:'worker',outcome:'answered',answer:result.body,mailIds:[result.id]},msg_3:{chatId:'head',outcome:'answered',answer:decision.body,mailIds:[decision.id]}};
  const host={session:async target=>target.chatId,call:async (route,method,p)=>method==='orchestration.inbox'?{messages:boxes[route.botId]}:outcomes[p.messageId]};
  const state=async()=>(await botActivity(host,team,manager,{},()=>{throw Error('Unexpected paired call');})).rows[0];
  assert.equal((await state()).state,'accepted by direct manager');
  decision.from_handle=address('sibling');
  assert.equal((await state()).reviewId,null);
  decision.from_handle=address('head');
  decision.body='ACCEPT msg_another Checked';
  outcomes.msg_3.answer=decision.body;
  assert.equal((await state()).reviewId,null);
  outcomes.msg_1.outcome='stored';
  assert.equal((await state()).resultId,null);
  outcomes.msg_1.outcome='answered';
  boxes.worker.push({...assignment,id:'msg_duplicate'});
  assert.equal((await state()).state,'duplicate assignment; review withheld');
});

test('public mailbox shows the exact linked review while withholding native acceptance',async()=>{
  const assignment=ask('msg_1','head','worker','assign/one');
  const result=reply('msg_2','msg_1','worker','head','Reviewed file');
  const review=ask('msg_3','worker','head','review/msg_1');
  const decision=reply('msg_4','msg_3','head','worker','REWORK msg_2 Correct the file');
  const boxes={worker:[assignment,decision],head:[result,review]};
  const read=async target=>boxes[target.botId];
  assert.equal((await stockBotMail(team,manager,read)).rows[0].state,'Manager replied REWORK; native outcome unverified');
  assert.equal((await stockBotMail(team,manager,read)).rows[0].reviewId,decision.id);
  result.body='BLOCKED: the manager is not advertised';
  assert.deepEqual((await stockBotMail(team,manager,read)).rows[0],{id:assignment.id,state:'Linked reply reports a blocker',resultId:result.id,reviewId:null});
  result.body='Reviewed file';
  decision.from_handle=address('sibling');
  assert.equal((await stockBotMail(team,manager,read)).rows[0].state,'Linked reply in manager inbox; review unverified');
});

test('role recovery checks the original chat and message ID after an ambiguous native send',async()=>{
  const preparedTeam=structuredClone(team);
  const roleCalls=[];
  let recorded=false, paused=false;
  const rpc=async(method,p={})=>{
    if(method==='status.get')return {hostDescriptor:{installationId:'desk'}};
    if(method==='bots.roster')return {bots:[{id:'head',paused}]};
    if(method==='bots.chats')return {chats:[{id:'head',home:true}]};
    if(method==='orchestration.partyLocation')return {location:{kind:'chat',sessionId:'head'}};
    if(method==='orchestration.sessionAddress')return {orcaSessionId:address('head')};
    if(method==='agentSession.history')return {ok:true,page:{sessionId:'head',fence:4}};
    if(method==='agentSession.send'){roleCalls.push(p.envelope.clientOperationId);throw Error('Lost acknowledgement');}
    if(method==='agentSession.sendRecorded'){assert.deepEqual(p,{sessionId:'head',clientMessageId:roleCalls[0]});return {recorded};}
    throw Error('Unexpected '+method);
  };
  const invoke=async({op,params})=>{
    if(op==='_botSeat')return {team:preparedTeam,member:manager,addresses:{}};
    assert.equal(op,'_botRoleRecord');
    assert.equal(params.previousState,preparedTeam.botRoles?.head?.state??null);
    preparedTeam.botRoles={head:params.role};
  };
  const prepare=()=>mediateBot({op:'prepareBot',input:{teamId:'team',memberId:'head',configVersion:1},invoke,rpc,authority:async()=>{}});
  await assert.rejects(prepare(),/Lost acknowledgement/);
  assert.equal(preparedTeam.botRoles.head.state,'submitted');
  await assert.rejects(prepare(),/unresolved/);
  recorded=true;
  assert.equal((await prepare()).status,'recorded');
  assert.equal(roleCalls.length,1);
  paused=true;
  await assert.rejects(prepare(),/paused/);
});

test('a reverse route cannot pin a non-Home chat or send new mail to a managed agent on the client',()=>{
  const server={bot:{...bot('server'),route:'server',hostId:'peer',environmentId:'env',pairingRevision:9}};
  assert.ok(mailRoute(server,{bot:{...bot('local'),home:false}},'desk',{}).blocked);
  assert.ok(mailRoute(server,{id:'agent'},'desk',{agent:'term_bound'}).blocked);
  const listening={bot:{...bot('client-bot'),route:'client',hostId:'client-id',chatId:null}};
  assert.deepEqual(mailRoute(listening,manager,'desk',{}),{resolveEnvironmentFor:'desk',botId:'head',chatId:'head',afterResolutionArgs:['--to','bot:head','--chat','head']});
  assert.deepEqual(mailRoute(server,child,'desk',{}).args,['--on-client','desk','--to','bot:worker']);
});
