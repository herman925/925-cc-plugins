import {randomBytes} from 'node:crypto';
import {botHost} from './bot-host.mjs';
import {botActivity} from './bot-activity.mjs';
import {botRoleBrief} from '../bot-members.mjs';

export async function mediateBot({op,input,invoke,rpc,paired,environments,authority}) {
  const host=botHost({rpc,paired,environments});
  const internal=async (op,params)=>{await authority();return invoke({op,params});};
  if(op==='discoverBots') {
    const catalog=await host.discover();
    await internal('_botCatalog',catalog);
    return catalog;
  }
  if(op==='updateBotRoster') return internal('_updateBotRoster',input);
  const {team,member,addresses}=await internal('_botSeat',input);
  if(op==='botActivity') {
    const seat={teamId:team.id,memberId:member.id,configVersion:team.configVersion};
    let observation;
    try {observation=await botActivity(host,team,member,addresses,params=>internal('_verifyBotMail',params));}
    catch(error) {
      const saved=await internal('_botEvidence',{seat});
      if(!saved.length)throw error;
      return {rows:saved,detail:'Showing previous observations. '+error.message};
    }
    const rows=await internal('_botEvidence',{seat,rows:observation.rows});
    const current=new Set(observation.rows.map(row=>row.id));
    return {rows:rows.map(row=>current.has(row.id)?row:{...row,state:'Previously observed · '+row.state}),detail:observation.detail};
  }
  if(op==='openBot') return host.open(member.bot);
  const localHostId=(await rpc('status.get')).hostDescriptor?.installationId;
  if(!localHostId) throw Error('Local Orca installation identity is unavailable.');
  const previous=team.botRoles?.[member.id];
  const prior=previous?.configVersion===team.configVersion ? previous : null;
  if(member.bot.route==='client') {
    if(!member.boss) throw Error('A client-only Head needs an owner-facing chat on its host. This pairing advertises mail only.');
    return {status:'mail-only',detail:'Role instructions travel in the assignment. The listening client chooses the receiving chat.'};
  }
  const record=(role,previousState)=>internal('_botRoleRecord',{teamId:team.id,memberId:member.id,configVersion:team.configVersion,role,previousState});
  const operationId=prior?.operationId ?? Date.now()+'-'+randomBytes(16).toString('hex');
  if(prior?.state==='recorded') {
    if(await host.session(member.bot)!==prior.sessionId) throw Error('The role was recorded in an earlier session. Inspect the pinned conversation before preparing a new revision.');
    return {status:'recorded'};
  }
  if(prior?.state==='rejected') throw Error('Orca rejected this role message. Check the selected chat and choose its current binding in Edit roster.');
  const prepared=await host.prepare(member.bot,operationId,botRoleBrief(team,member,localHostId,addresses),prior);
  if(prior) {
    await record({...prior,state:'recorded'},'submitted');
    return {status:'recorded'};
  }
  const role={operationId,sessionId:prepared.sessionId,configVersion:team.configVersion,state:'submitted'};
  await record(role,null);
  // No automatic second send after timeout, crash, panel closure or lost acknowledgement.
  const result=await host.call(member.bot,'agentSession.send',prepared.params);
  if(result?.ok===true && result.value?.clientMessageId===operationId && result.value.submission?.dispatchState==='rejected') {
    await record({...role,state:'rejected'},'submitted');
    throw Error('Orca rejected the role message. Check the selected chat.');
  }
  if(result?.ok!==true || result.value?.clientMessageId!==operationId) {
    throw Error('Bot role delivery was refused or unverified. Check the original submission in the roster.');
  }
  await record({...role,state:'recorded'},'submitted');
  return {status:'recorded'};
}
