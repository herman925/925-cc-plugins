import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';

// Only the Orca boundary is synthetic. Each scripted actor reads the role actually delivered to its
// seat and addresses its direct reports using the resulting native send arguments.
export function botFixture(db) {
  const places=['desk','server'], bots=places.flatMap(place=>['Head','Lead','Worker'].map(role=>({
    id:place+'-'+role,name:place+' '+role,place,chat:place+'-'+role+'-chat'
  })));
  const roles=new Map(), sends=new Set(), inbox=new Map(), outcomes=new Map(), openings=[];
  const addr=bot=>'orca_session_id:'+bot.chat;
  const id=()=>'msg_'+randomUUID().slice(0,12);
  const mail=(bot,row)=>{const box=inbox.get(bot.id)??[];box.push(row);inbox.set(bot.id,box);};
  // The mailbox/peer tables below are the subset of schema 52 read by bot-mail-proof.
  db.exec(`ALTER TABLE messages ADD COLUMN to_handle TEXT; ALTER TABLE messages ADD COLUMN reply_to TEXT;
    CREATE TABLE peer_questions_out(message_id TEXT,conversation_id TEXT,peer_fingerprint TEXT,asker TEXT,environment_id TEXT);
    CREATE TABLE peer_mail_conversations(conversation_id TEXT,role TEXT,environment_id TEXT,peer_fingerprint TEXT);
    CREATE TABLE peer_mail_messages(message_id TEXT,conversation_id TEXT,remote_party TEXT);
    CREATE TABLE federation_relay_items(dispatch_id TEXT,direction TEXT,kind TEXT,message_id TEXT,payload TEXT);
    PRAGMA user_version=52;`);
  function exchange(sender,recipient,args,subject,respond) {
    const cross=sender.place!==recipient.place;
    const expected=cross?(sender.place==='desk'?['--on','pair','--to','bot:'+recipient.id,'--chat',recipient.chat]:['--on-client','desk','--to','bot:'+recipient.id]):['--to','bot:'+recipient.id,'--chat',recipient.chat];
    assert.deepEqual(args,expected);
    const request={id:id(),subject,type:'question',from_handle:cross?'peer display':addr(sender),to_handle:addr(recipient),body:'assignment'};
    mail(recipient,request);
    const body=respond(request);
    const answer={id:id(),thread_id:request.id,subject:'Re: '+subject,type:'status',payload:JSON.stringify({requestId:request.id,botAnswer:{}}),body,from_handle:cross?'peer display':addr(recipient),to_handle:addr(sender)};
    mail(sender,answer);
    outcomes.set(request.id,{chatId:recipient.chat,outcome:'answered',answer:cross?null:body,mailIds:cross?[]:[answer.id]});
    outcomes.set('client:'+request.id,{chatId:null,outcome:'answered',answer:body,mailIds:[answer.id]});
    if(cross) {
      const conversation=id(),localAsker=sender.place==='desk';
      db.prepare('INSERT INTO peer_mail_conversations VALUES (?,?,?,?)').run(conversation,localAsker?'home':'peer','pair','fixture-key');
      const msg=localAsker?answer:request;
      db.prepare('INSERT INTO messages(id,to_handle,reply_to,body) VALUES (?,?,?,?)').run(msg.id,msg.to_handle,localAsker?request.id:null,msg.body);
      db.prepare('INSERT INTO peer_mail_messages VALUES (?,?,?)').run(msg.id,conversation,localAsker?addr(recipient):null);
      if(localAsker)db.prepare('INSERT INTO peer_questions_out VALUES (?,?,?,?,?)').run(request.id,conversation,'fixture-key',addr(sender),'pair');
      else db.prepare('INSERT INTO federation_relay_items VALUES (?,?,?,?,?)').run(conversation,'to_home','peer_mail',answer.id,JSON.stringify({replyTo:request.id,fromAddress:addr(recipient),body,botAnswer:{requestId:request.id}}));
    }
    return {request,answer};
  }
  function ownerGoal(team,head) {
    function assign(boss) {
      const text=roles.get(boss.id);
      const packet=text.split('Direct reports and their routing arguments: ')[1]?.split('\n\n')[0];
      if(!packet)return;
      for(const route of JSON.parse(packet)){
        assert.ok(!route.blocked);
        const child=bots.find(row=>route.args.includes('bot:'+row.id));
        const slot=team.members.find(row=>row.id===route.member);
        assert.equal(slot.bot.botId,child.id);
        const bossSlot=team.members.find(row=>row.bot?.botId===boss.id);
        assert.equal(slot.boss,bossSlot.id);
        const prefix='TEAM/'+team.id+'/'+team.configVersion+'/'+slot.id+'/';
        const {request,answer}=exchange(boss,child,route.args,prefix+'assign/'+randomUUID(),()=>{
          assign(child);
          return 'Evidence from '+child.id;
        });
        exchange(child,boss,route.reviewRoute.args,prefix+'review/'+request.id,()=>{
          const received=inbox.get(boss.id).find(row=>row.id===answer.id && row.thread_id===request.id);
          assert.equal(received.body,'Evidence from '+child.id);
          return 'ACCEPT '+received.id+' Evidence checked.';
        });
      }
    }
    assign(head);
  }
  function api(place,team) {
    return async(method,p={})=>{
      const own=bots.filter(b=>b.place===place);
      const row=own.find(b=>b.chat===p.sessionId || b.chat===p.envelope?.sessionId || addr(b)===p.address);
      switch(method) {
        case 'status.get': return {hostDescriptor:{installationId:place}};
        case 'bots.roster':return {bots:own.map(b=>({id:b.id,name:b.name,agent:'codex',paused:false}))};
        case 'bots.chats':return {chats:own.filter(b=>b.id===p.botId).map(b=>({id:b.chat,title:'Disposable',closed:false,home:true}))};
        case 'orchestration.partyLocation':return {location:{kind:'chat',sessionId:row.chat}};
        case 'orchestration.sessionAddress':return {orcaSessionId:addr(row)};
        case 'agentSession.history':return {ok:true,page:{sessionId:row.chat,fence:1}};
        case 'agentSession.send': {
          assert.ok(row && !sends.has(p.envelope.clientOperationId));
          sends.add(p.envelope.clientOperationId);
          roles.set(row.id,p.body.blocks[0].text);
          return {ok:true,fence:1,value:{clientMessageId:p.envelope.clientOperationId,submission:{dispatchState:'accepted'}}};
        }
        case 'agentSession.sendRecorded':return {recorded:sends.has(p.clientMessageId)};
        case 'agentSession.reveal':
          openings.push(row.id);
          // In this fixture the owner gives a bounded goal in the opened Head chat.
          if(team?.members.find(m=>!m.boss)?.bot?.botId===row.id)ownerGoal(team,row);
          return {ok:true,sessionId:row.chat};
        case 'orchestration.inbox':return {messages:inbox.get(own.find(b=>addr(b)===p.terminal)?.id)??[]};
        case 'bots.request.outcome':return outcomes.get((p.onClient?'client:':'')+p.messageId);
        default:throw Error('Unsupported bot fixture method '+method);
      }
    };
  }
  return {api,bots,roles,openings,environments:async()=>[{id:'pair',name:'Test server',pairingRevision:1}]};
}
