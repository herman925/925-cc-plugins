import {withOrchestrationSnapshot} from './orchestration-snapshot.mjs';

// Paired inbox rows expose display names and omit reply_to. Verify the native linkage at the
// local end of the pairing. Retention or a newer schema can remove proof without invalidating mail.
export async function verifyBotMail(userData,{requestId,answerId,environmentId,asker,receiver,localAsker,body,managed}) {
  return withOrchestrationSnapshot(userData,{version:52,pathError:'Orca mailbox path is unverified.',schemaError:'This Orca mailbox schema cannot verify paired bot replies.'},db=>{
    if(managed) {
      const rows=db.prepare(`SELECT a.id, a.body FROM messages q JOIN messages a ON a.reply_to=q.id
        WHERE q.id=? AND q.type='question' AND q.from_handle=? AND q.to_handle=?
        AND a.from_handle=q.to_handle AND a.to_handle=q.from_handle LIMIT 2`).all(requestId,asker,receiver);
      return rows.length===1 ? rows[0] : null;
    }
    if(localAsker) {
      const row=db.prepare(`SELECT m.body FROM peer_questions_out q
        JOIN peer_mail_conversations c ON c.conversation_id=q.conversation_id AND c.peer_fingerprint=q.peer_fingerprint
        JOIN peer_mail_messages p ON p.conversation_id=c.conversation_id
        JOIN messages m ON m.id=p.message_id
        WHERE q.message_id=? AND m.id=? AND q.asker=? AND m.to_handle=q.asker AND m.reply_to=q.message_id
        AND c.role='home' AND c.environment_id=? AND q.environment_id=c.environment_id AND p.remote_party=?`)
        .get(requestId,answerId,asker,environmentId,receiver);
      return row?.body===body;
    }
    const row=db.prepare(`SELECT r.payload FROM messages m JOIN peer_mail_messages p ON p.message_id=m.id
      JOIN peer_mail_conversations c ON c.conversation_id=p.conversation_id
      JOIN federation_relay_items r ON r.dispatch_id=c.conversation_id
      WHERE m.id=? AND m.to_handle=? AND c.role='peer' AND c.environment_id=?
      AND r.kind='peer_mail' AND r.direction='to_home' AND r.message_id=?`).get(requestId,receiver,environmentId,answerId);
    if(!row)return false;
    const native=JSON.parse(row.payload);
    return native.fromAddress===receiver && native.replyTo===requestId && native.botAnswer?.requestId===requestId && native.body===body;
  });
}
