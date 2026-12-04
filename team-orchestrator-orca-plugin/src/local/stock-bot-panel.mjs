import {createHash, randomUUID} from 'node:crypto';
import {isAbsolute,join} from 'node:path';
import {lstat} from 'node:fs/promises';
import {stockBotMail} from './stock-bot-mail.mjs';
import {botHost} from './bot-host.mjs';
import {botKey, botRoleBrief} from '../bot-members.mjs';
import {openTeamStore} from './store.mjs';
import {projectRoot, syncProjectRoles} from './project-roles.mjs';
import {planTeam,emptyTeamState} from '../team.mjs';

// The stock plugin host supplies its active profile and focused workspace. Use published CLI
// selectors only. In particular, a worker has no mail sender identity of its own.
export function stockBotPanel({host, cli, profile, openStore = openTeamStore}) {
  const stores = new Map(), selections = new Map();
  let catalog;
  const environments = async () => (await cli(['environment','list'])).environments;
  async function at(selector, method, params) {
    const run = args => cli([...args,'--environment',selector]);
    if (method === 'status.get') {
      const {installationId} = await run(['worktree','ps','--limit','1']);
      return {hostDescriptor:{installationId}};
    }
    if (method === 'bots.roster') return run(['bot','list']);
    if (method === 'bots.chats') return run(['bot','chats','--bot',params.botId]);
    throw Error('This operation is unavailable through the stock Orca CLI.');
  }
  const adapter = botHost({
    rpc:(method,params)=>at('local',method,params), environments,
    paired:async (target,method,params)=>{
      const row = (await environments()).find(row=>row.id===target.environmentId);
      if (!row || row.pairingRevision!==target.pairingRevision) throw Error('The saved Orca pairing changed.');
      return at(row.id,method,params);
    }
  });
  async function focused() {
    const focus = await host.call('workspace.readContext');
    if (!focus?.workspaceId) throw Error('Select a project in Orca first.');
    const selectedId=focus.workspaceId;
    const selector = /^(identity:|folder:)/.test(selectedId) ? selectedId : 'id:'+selectedId;
    const {worktree} = await cli(['worktree','show','--worktree',selector,'--environment','local']);
    const observedId=selectedId.startsWith('identity:') ? 'identity:'+worktree?.identity?.key : worktree?.id;
    if (!worktree || observedId!==selectedId || !isAbsolute(worktree.path) || (worktree.hostId??worktree.identity?.executionHostId)!=='local') throw Error('The selected workspace or execution host changed.');
    const workspaceKey = createHash('sha256').update(JSON.stringify([worktree.id,'local'])).digest('hex');
    const scope = {workspaceId:worktree.id,executionHostId:'local',kind:worktree.id.startsWith('folder:')?'folder':'git',displayName:focus.displayName||worktree.displayName||'Workspace',branch:focus.branch??'',workspaceKey};
    return {scope, root:await projectRoot(worktree,scope), focus:selectedId};
  }
  function verifySelections(bots) {
    for (const bot of bots.filter(Boolean)) {
      const found=catalog?.bots.find(row=>!row.paused && botKey(row.bot)===botKey(bot));
      if (!found || found.bot.home!==bot.home || found.bot.name!==bot.name || found.bot.hostName!==bot.hostName) throw Error('Refresh bots and select the current saved conversation.');
    }
  }
  return async ({op,params={},nonce}={})=>{
    if (typeof profile!=='string' || !isAbsolute(profile)) throw Error('The stock Orca worker did not supply its active profile.');
    if (op==='ping') return {...(typeof nonce==='string'?{nonce}:{}),ready:true,platform:process.platform,workerPid:process.pid,stockRoster:true,detail:'Public Orca roster and native CLI'};
    if (op==='claudeContext') {
      const detail='Claude context connection is unavailable on this Orca desktop.';
      if (Object.hasOwn(params??{},'enabled')) throw Error(detail);
      return {supported:false,enabled:false,detail};
    }
    const {scope,root,focus}=await focused();
    if (op==='botSettingsTarget' && params.workspaceKey!==scope.workspaceKey) throw Error('The active workspace changed. Reopen the roster.');
    const authority=async()=>{
      if ((await host.call('workspace.readContext'))?.workspaceId!==focus) throw Error('The active workspace changed. Reopen the roster.');
    };
    if (op==='context') {
      const selectionToken=randomUUID();
      if (selections.size>=128) selections.delete(selections.keys().next().value);
      selections.set(selectionToken,scope.workspaceKey);
      return {workspaceKey:scope.workspaceKey,displayName:scope.displayName,executionHostId:'local',nativeAgentLaunch:false,botRoster:true,selectionToken};
    }
    if (op==='discoverBots') {
      const discovered=await adapter.discover();
      await authority();
      catalog=discovered;
      return discovered;
    }
    if (op==='capabilities') return {workspaceKey:scope.workspaceKey,executionHostId:'local',connection:'connected',observedAt:Date.now(),agents:{},session:{status:'missing'}};
    if ((op==='load'||op==='rosterStatus'||op==='botSettingsTarget') && !stores.has(root)) {
      try {await lstat(join(root,'.orca','team-orchestrator','team.sqlite'));}
      catch(error) {
        if(error.code!=='ENOENT')throw error;
        if(op==='botSettingsTarget') throw Error('This operation needs a current bot seat.');
        return {workspaceKey:scope.workspaceKey,value:emptyTeamState(),telemetry:{members:{},observedAt:null}};
      }
    }
    if (!stores.has(root)) stores.set(root,openStore({userData:profile,projectRoot:root}).catch(error=>{stores.delete(root);throw error;}));
    const store=await stores.get(root);
    if (op==='load'||op==='rosterStatus') return {workspaceKey:scope.workspaceKey,value:store.readSnapshot(),telemetry:{members:{},observedAt:null}};
    if (op==='updateSettings') {await authority();return {value:store.updateSettings(params)};}
    if (op==='createTeam'||op==='updateBotRoster') {
      if(op==='updateBotRoster' && !store.readSnapshot().teams.some(row=>row.id===params.teamId && row.scope.workspaceKey===scope.workspaceKey)) throw Error('Open the workspace that owns this roster.');
      const replay=store.replay(op,params);
      let snapshot=replay;
      if (!snapshot) {
        if (op==='createTeam' && (selections.get(params.selectionToken)!==scope.workspaceKey || !planTeam(params.form).members.some(row=>row.bot))) throw Error('Select at least one bot on the current project. Managed agent launches require the compatible native adapter.');
        const bots=Object.values(op==='createTeam'?params.form.bots:params.changes);
        if(bots.some(Boolean)) catalog=await adapter.discover();
        verifySelections(bots);
        await authority();
        snapshot=op==='createTeam' ? store.createTeam(params,{...scope,projectPath:root}) : store.updateBotRoster(params);
      }
      const team=op==='createTeam'?snapshot.teams.at(-1):snapshot.teams.find(row=>row.id===params.teamId);
      if(team.configuration.projectRoleFiles===1) await syncProjectRoles(team,root);
      return {value:snapshot};
    }
    const team=store.readSnapshot().teams.find(row=>row.id===params.teamId && row.scope.workspaceKey===scope.workspaceKey);
    const member=team?.members.find(row=>row.id===params.memberId);
    if(!member?.bot || team.configVersion!==params.configVersion) throw Error('This operation needs a current bot seat. Managed sessions use the native adapter.');
    if(op==='botSettingsTarget') {
      const {route,botId,hostId,environmentId,pairingRevision}=member.bot;
      if(route==='client') throw Error('Open Settings on the bot’s computer. A listening client cannot be opened from this Orca desktop.');
      await authority();
      if(!store.readSnapshot().teams.some(row=>row.id===team.id && row.configVersion===team.configVersion)) throw Error('The roster changed. Select the bot again.');
      return {workspaceId:focus,botId,installationId:hostId,...(route==='server'?{environmentId,pairingRevision}:{})};
    }
    if(!['prepareBot','openBot','botActivity'].includes(op)) throw Error('This operation requires the compatible native adapter.');
    const current=await adapter.discover();
    const binding=current.bots.find(row=>botKey(row.bot)===botKey(member.bot) && !row.paused && row.bot.home===member.bot.home);
    if(!binding) throw Error('The selected bot, conversation or pairing is unavailable. Refresh discovery in Edit roster.');
    if(member.bot.route==='client' && !member.boss) throw Error('A listening-client pairing cannot select an owner-facing Head chat. Open the team on the Head’s host or choose a pinned chat.');
    if(op==='botActivity') {
      if(member.bot.route==='client') throw Error('Only the listening client can inspect the receiving mailbox.');
      return stockBotMail(team,member,async bot=>{
        if(!current.bots.some(row=>botKey(row.bot)===botKey(bot) && !row.paused)) throw Error('The selected bot or pairing is unavailable.');
        const address='orca_session_id:'+bot.chatId;
        const selector=bot.route==='local'?'local':bot.environmentId;
        const {messages}=await cli(['orchestration','inbox','--terminal',address,'--limit','100','--full','--environment',selector]);
        if(bot.route==='server' && !(await environments()).some(row=>row.id===bot.environmentId && row.pairingRevision===bot.pairingRevision)) throw Error('The pairing changed during the mailbox read.');
        return messages.filter(row=>row.to_handle===address);
      });
    }
    return {status:'owner-handoff',brief:botRoleBrief(team,member,current.localHostId,{},true),head:!member.boss,destination:binding.bot.hostName+' / '+binding.bot.name+' / '+binding.chatName,chatId:binding.bot.chatId};
  };
}
