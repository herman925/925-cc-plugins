import {mkdtemp,mkdir,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {openTeamStore} from '../src/local/store.mjs';
import {stockBotPanel} from '../src/local/stock-bot-panel.mjs';

export async function stockFixture(){
  const root=await mkdtemp(join(tmpdir(),'stock-roster-'));
  const stores=[];
  const project=join(root,'project'),profile=join(root,'profile');
  await Promise.all([mkdir(profile),mkdir(project)]);
  const local='desktop',remote='server';
  let focus='identity:current';
  let pairingRevision=4, ravenName='Raven';
  let focusAfterShow;
  const host={call:async method=>method==='workspace.readContext'?{workspaceId:focus}:{workspaces:[{id:focus,name:'Test',hostId:'local',kind:'folder',path:project}]}};
  const commands=[];
  const cli=async args=>{
    commands.push(args);
    const server=args.at(-1)==='pair';
    if(args[0]==='environment')return {environments:[{id:'pair',name:'Remote',pairingRevision}]};
    if(args[0]==='worktree'&&args[1]==='show'){
      const key=focus.slice('identity:'.length);
      if(focusAfterShow) {focus=focusAfterShow;focusAfterShow=undefined;}
      return {worktree:{id:'folder:'+key,identity:{key},hostId:'local',path:project}};
    }
    if(args[0]==='worktree')return {installationId:server?remote:local};
    if(args[1]==='list')return {bots:[{id:'bot',name:ravenName},{id:'second',name:'Finch'}]};
    if(args[1]==='chats')return {chats:[{id:'chat-'+args[3],title:'Pinned',home:true,closed:false}]};
    if(args[1]==='inbox')return {messages:[]};
    throw Error('Unexpected native effect '+args[0]);
  };
  const openStore=async options=>{
    const store=await openTeamStore(options);
    stores.push(store);
    return store;
  };
  const panel=()=>stockBotPanel({host,cli,profile,openStore});
  return {panel,commands,local,remote,moveFocusAfterShow:id=>{focusAfterShow=id;},rename:name=>{ravenName=name;},rePair:()=>pairingRevision++,async close(){
    for(const store of stores) store.close();
    await rm(root,{recursive:true,force:true,maxRetries:3});
  }};
}
