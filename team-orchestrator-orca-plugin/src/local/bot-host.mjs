import {botKey, validateBot} from '../bot-members.mjs';
import {sendFingerprint} from './teamwork.mjs';

const isId = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/.test(value);
function hostIdentity(status) {
  const id = status?.hostDescriptor?.installationId;
  if (!isId(id)) throw Error('Orca did not publish this host’s installation identity.');
  return id;
}
// The renderer supplies seat IDs only. Every RPC method, pairing and native session used for effects
// comes from the saved roster and a fresh host observation.
export function botHost({rpc, paired, environments}) {
  const call = (bot,method,params) => bot.route === 'server' ? paired(bot,method,params) : rpc(method,params);
  async function discover() {
    const bots = [], issues = [];
    async function inventory(route,hostName,target) {
      const status = await call(target,'status.get');
      const hostId = hostIdentity(status);
      const host = {route,hostName,hostId,...(route==='server'?{environmentId:target.environmentId,pairingRevision:target.pairingRevision}:{})};
      const roster = await call(target,'bots.roster',{allComputers:route==='local',withoutChats:true});
      if (!Array.isArray(roster?.bots)) throw Error('Bot discovery is unsupported.');
      await Promise.all(roster.bots.filter(row=>!row.server).map(async row=>{
        try {
          const result = await call(target,'bots.chats',{botId:row.id});
          for (const chat of result.chats.filter(chat=>!chat.closed)) {
            const bot = validateBot({...host,botId:row.id,name:row.name,chatId:chat.id,home:chat.home===true});
            bots.push({bot,paused:row.paused===true,chatName:chat.home?'Home Chat':(chat.title || chat.id)});
          }
          if (!result.chats.some(chat=>!chat.closed)) issues.push(hostName+' / '+row.name+' has no reachable chat.');
        } catch(error) { issues.push(hostName+' / '+row.name+': '+error.message); }
      }));
      for (const client of route==='local' ? roster.clients ?? [] : []) for (const row of client.bots ?? []) {
        bots.push({bot:validateBot({route:'client',hostName:client.name,hostId:client.onClient,botId:row.id,name:row.name,chatId:null}),chatName:'Client chooses receiving chat'});
      }
      return hostId;
    }
    const localHostId = await inventory('local','This computer',{route:'local'});
    try {
      const servers = await environments();
      await Promise.all(servers.map(async server=>{
        try {
          if (!isId(server.id) || !Number.isSafeInteger(server.pairingRevision)) throw Error('Pairing identity is unavailable.');
          await inventory('server',server.name,{route:'server',environmentId:server.id,pairingRevision:server.pairingRevision});
        } catch(error) {issues.push(server.name+': '+error.message);}
      }));
    } catch(error) {issues.push('Paired servers: '+error.message);}
    return {localHostId,bots:bots.sort((a,b)=>botKey(a.bot).localeCompare(botKey(b.bot))),issues};
  }
  async function session(bot) {
    validateBot(bot);
    if (bot.route === 'client') throw Error('This paired client only accepts native bot mail. Its chat cannot be opened or provisioned from this server.');
    if (hostIdentity(await call(bot,'status.get')) !== bot.hostId) throw Error('Bot host identity changed. Reopen roster editing to select its current pairing.');
    const roster = await call(bot,'bots.roster',{withoutChats:true});
    const target = roster.bots.find(row=>row.id===bot.botId && !row.server);
    if (!target || target.paused) throw Error('The selected bot is paused, disconnected or no longer on the saved host.');
    const chat = (await call(bot,'bots.chats',{botId:bot.botId})).chats.find(chat=>chat.id===bot.chatId && !chat.closed);
    if (!chat || (bot.home && !chat.home)) throw Error('The selected bot chat is closed or replaced. Choose its conversation in Edit roster.');
    const location = (await call(bot,'orchestration.partyLocation',{address:'orca_session_id:'+chat.id}))?.location;
    if(location?.kind!=='chat' || !isId(location.sessionId)) throw Error('The selected bot chat has no verified live session.');
    const canonical = await call(bot,'orchestration.sessionAddress',{sessionId:location.sessionId});
    if(canonical?.orcaSessionId!=='orca_session_id:'+chat.id) throw Error('Bot conversation lineage changed.');
    return location.sessionId;
  }
  return {discover,session,call,
    async open(bot) {
      const sessionId = await session(bot);
      const result = await call(bot,'agentSession.reveal',{sessionId,...(bot.route==='server'?{navigation:'caller'}:{})});
      if (result?.ok!==true || result.sessionId!==sessionId) throw Error('Orca could not open the verified bot chat.');
      return {opened:true};
    },
    async prepare(bot,identity,brief,prior) {
      const sessionId = await session(bot);
      if(prior) {
        if(prior.sessionId!==sessionId) throw Error('The session advanced after submission. Inspect the original chat before any further role delivery.');
        const seen = await call(bot,'agentSession.sendRecorded',{sessionId,clientMessageId:identity});
        if(seen?.recorded!==true) throw Error('The previous role submission is unresolved. Inspect the saved conversation; no duplicate was sent.');
        return {recorded:true};
      }
      const history = await call(bot,'agentSession.history',{sessionId,direction:'tail',limit:1});
      const fence = history?.page?.fence;
      if(!history?.ok || history.page.sessionId!==sessionId || !Number.isSafeInteger(fence) || fence<1) throw Error('The bot session fence is unavailable.');
      const body={kind:'message',role:'user',blocks:[{type:'text',text:brief}]};
      const delivery='queue-if-active';
      return {sessionId,params:{envelope:{sessionId,clientOperationId:identity,expectedRuntimeFence:fence,payloadFingerprint:sendFingerprint(sessionId,body,delivery)},body,delivery}};
    }
  };
}
