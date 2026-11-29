// Read native question and answer records from both ends of each direct edge.
// Inbox reads never consume mail. A subject only identifies candidates.
const questionId = /^msg_[A-Za-z0-9_-]{1,160}$/;
export function answerFor(messages, request) {
  const answers=messages.filter(message=>{
    if(message.thread_id!==request.id || !questionId.test(message.id)) return false;
    try {const payload=JSON.parse(message.payload);return payload?.requestId===request.id && Boolean(payload.botAnswer);}
    catch {return false;}
  });
  return answers.length===1 ? answers[0] : null;
}
export function reportsBlocker(answer) {
  return /^BLOCKED(?:\s|:|$)/i.test(answer?.body?.trim() ?? '');
}
export async function botActivity(host,team,member,addresses,verifyPeer) {
  const parent=team.members.find(row=>row.id===member.boss);
  const cache=new Map();
  async function inbox(row) {
    if(cache.has(row.id))return cache.get(row.id);
    if(row.bot?.route==='client')throw Error('Client admission and chat identity can only be inspected on the listening client.');
    const session=row.bot ? await host.session(row.bot) : null;
    const address=session ? 'orca_session_id:'+row.bot.chatId : addresses[row.id];
    if(!address)throw Error('The saved member has no verified mail address.');
    const route=row.bot ?? {route:'local'};
    const {messages}=await host.call(route,'orchestration.inbox',{terminal:address,limit:100});
    if(!Array.isArray(messages))throw Error('Native mailbox evidence is unavailable.');
    const view={address,session,route,managed:!row.bot,messages:messages.filter(message=>message.to_handle===address || session && message.to_handle==='orca_session_id:'+session)};
    cache.set(row.id,view);
    return view;
  }
  async function observedAnswer(request,receiver,asker) {
    if(!questionId.test(request.id) || request.type!=='question')return null;
    if(receiver.managed) {
      if(asker.route.route!=='local') return {state:'managed reply route unverified'};
      const answer=await verifyPeer({managed:true,requestId:request.id,asker:asker.address,receiver:receiver.address});
      return answer ? {state:'reply received; direct review pending',answer} : {state:'managed reply unverified'};
    }
    const native=await host.call(receiver.route,'bots.request.outcome',{messageId:request.id});
    if(![receiver.session,receiver.route.chatId].includes(native?.chatId) || !native?.chatId) return null;
    if(native.outcome!=='answered')return {state:native.outcome??'stored; answer pending'};
    const answer=answerFor(asker.messages,request);
    if(!answer || native.answer!=null && answer.body!==native.answer) return {state:'answered on receiver; return unverified'};
    const remote=[receiver,asker].find(view=>view.route.route==='server');
    if(remote && receiver.route.hostId!==asker.route.hostId) {
      const proof=await verifyPeer({requestId:request.id,answerId:answer.id,environmentId:remote.route.environmentId,asker:asker.address,receiver:receiver.address,localAsker:remote===receiver,body:answer.body});
      if(!proof)return {state:'paired reply provenance unverified'};
      if(remote===asker) {
        const returned=await host.call(asker.route,'bots.request.outcome',{messageId:request.id,onClient:true});
        if(returned.outcome!=='answered' || returned.answer!==answer.body || !returned.mailIds?.includes(answer.id))return {state:'client reply awaiting verified return'};
      }
    } else if(request.from_handle!==asker.address || answer.from_handle!==receiver.address || !native.mailIds?.includes(answer.id) || native.answer!==answer.body) return {state:'mail authorship unverified'};
    return {state:'reply received; direct review pending',answer};
  }
  const rows=[];
  for(const child of [...(parent?[member]:[]),...team.members.filter(row=>row.boss===member.id)]) {
    const manager=team.members.find(row=>row.id===child.boss);
    if(!child.bot && !addresses[child.id] || !manager.bot && !addresses[manager.id])continue;
    const target=await inbox(child), supervisor=await inbox(manager);
    const prefix='TEAM/'+team.id+'/'+team.configVersion+'/'+child.id+'/';
    const candidates=target.messages.filter(row=>row.type==='question' && row.subject.startsWith(prefix+'assign/'));
    for(const request of candidates.slice(0,16)) {
      const observation=await observedAnswer(request,target,supervisor);
      if(!observation)continue;
      let state=observation.state, reviewId=null;
      const sameAttempt=candidates.filter(row=>row.subject===request.subject);
      if(sameAttempt.length>1) state='duplicate assignment; review withheld';
      else if(reportsBlocker(observation.answer)) state='Direct report reported a blocker';
      else if(observation.answer) {
        const reviews=supervisor.messages.filter(row=>row.type==='question' && row.subject===prefix+'review/'+request.id);
        if(reviews.length===1) {
          const review=await observedAnswer(reviews[0],supervisor,target);
          const decision=review?.answer?.body?.trim().split(/\s+/,2);
          if(decision?.[1]===observation.answer.id && ['ACCEPT','REWORK'].includes(decision[0])) {
            state=decision[0]==='ACCEPT'?'accepted by direct manager':'rework requested by direct manager';
            reviewId=review.answer.id;
          }
        }
      }
      rows.push({id:request.id,state,resultId:observation.answer?.id??null,reviewId});
    }
  }
  return {rows,detail:rows.length?'Direct-report native mail in the current configuration.':'No matching assignments in the latest 100 mailbox entries.'};
}
