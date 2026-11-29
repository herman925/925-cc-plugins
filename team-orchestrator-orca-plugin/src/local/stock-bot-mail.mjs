import {answerFor} from './bot-activity.mjs';

// The CLI drops reply_to from inbox rows. Thread and payload linkage are observable;
// a paired sender label and an ACCEPT body cannot supply a missing native attestation.
export async function stockBotMail(team,member,readInbox) {
  const inboxes=new Map();
  async function inbox(seat) {
    if(!inboxes.has(seat.id)) inboxes.set(seat.id,readInbox(seat.bot));
    return inboxes.get(seat.id);
  }
  const rows=[],issues=[];
  for(const child of team.members.filter(row=>row.boss && (row.id===member.id || row.boss===member.id))) {
    const boss=team.members.find(row=>row.id===child.boss);
    if(!child.bot || !boss?.bot || child.bot.route==='client' || boss.bot.route==='client') {
      issues.push('The direct edge to '+child.name+' has no pair of inspectable bot chats.');
      continue;
    }
    const prefix='TEAM/'+team.id+'/'+team.configVersion+'/'+child.id+'/';
    try {
      const [received,managerMail]=await Promise.all([inbox(child),inbox(boss)]);
      for(const request of received.filter(row=>row.type==='question' && row.subject?.startsWith(prefix+'assign/')).slice(0,16)) {
        const result=answerFor(managerMail,request);
        let state='Assignment in selected inbox; pickup unknown';
        if(result) state='Linked result in manager inbox; review unverified';
        if(result && child.bot.hostId===boss.bot.hostId && request.from_handle==='orca_session_id:'+boss.bot.chatId && result.from_handle==='orca_session_id:'+child.bot.chatId) {
          const reviews=managerMail.filter(row=>row.type==='question' && row.from_handle==='orca_session_id:'+child.bot.chatId && row.subject===prefix+'review/'+request.id);
          const review=reviews.length===1 && answerFor(received,reviews[0]);
          const words=review?.body?.trim().split(/\s+/,2);
          if(review?.from_handle==='orca_session_id:'+boss.bot.chatId && words?.[1]===result.id && ['ACCEPT','REWORK'].includes(words[0])) state='Manager replied '+words[0]+'; native outcome unverified';
        }
        rows.push({id:request.id,state,resultId:result?.id??null});
      }
    } catch(error){issues.push(child.name+' · '+error.message);}
  }
  return {rows,detail:['Latest 100 messages per chat. Stock CLI observations do not attest owner acceptance.',...issues].join(' ')};
}

