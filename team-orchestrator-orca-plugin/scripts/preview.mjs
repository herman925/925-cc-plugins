import {ensureDispatchDepth,requiredDispatchDepth} from '../src/local/dispatch-depth.mjs';
import {inspectTeamStorage} from '../src/local/storage-maintenance.mjs';
import { mediateOperation } from '../src/local/native-broker.mjs';
import {BOT_OPERATIONS} from '../src/public-operations.mjs';
import {mediateBot} from '../src/local/bot-operations.mjs';
import {botFixture} from '../test/bot-fixture.mjs';
// Development/test host only: real plugin persistence/service, fake Orca boundary.
import http from 'node:http';
import { spawn } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { readFile, writeFile, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { openTeamStore } from '../src/local/store.mjs';
import { createExecutor } from '../src/local/executor.mjs';
const port = Number(process.env.PORT || 4173);
const fixtures = new Map();
async function fixture(id, mode) {
  if (!/^[a-f0-9-]{36}$/.test(id)) throw Error('Invalid fixture identity');
  if (!fixtures.has(id)) fixtures.set(id, (async () => {
    const profile = await mkdtemp(join(tmpdir(), 'orca-panel-fixture-'));
    const store = await openTeamStore({ userData: profile });
    let nestedDepth=1;let runtimeEpoch='fixture-runtime';let creates = 0; let title = ''; const launches = new Map(); const sessionIds = new Set(); let host = mode==='remote-catalog' ? 'ssh:demo' : 'local';
    const cli = async args => {
      if (args[0] === 'worktree') { const id = args[3].replace(/^id:/, ''); return { worktree: { id, path:profile, repoId: 'repo', displayName: id.startsWith('folder:') ? 'Demo folder' : 'Demo workspace', hostId: host, branch: id.startsWith('folder:') ? '' : 'main' } }; }
      if (args[0] === 'repo') { assert.equal(args[3], 'id:repo'); return { repo: { id: 'repo', kind: mode === 'composite-folder' ? 'folder' : 'git' } }; }
      throw Error('CLI launch fallback is forbidden');
    };
    const internalKey = `fixture-${id}`;
    let executor; const history = new Map(); const agents = new Map();
    const journal=new DatabaseSync(join(profile,'agent-session-journal.db'));journal.exec('PRAGMA user_version=4; CREATE TABLE agent_session_records(session_id TEXT PRIMARY KEY,record_json TEXT); CREATE TABLE agent_session_operations(operation_key TEXT PRIMARY KEY,row_json TEXT NOT NULL)');
    const nativeDb = new DatabaseSync(join(profile, 'orchestration.db'));
    nativeDb.exec('CREATE TABLE runs(id TEXT PRIMARY KEY,objective TEXT,home_database TEXT,coordinator_handle TEXT,coordinator_pane_key TEXT,coordinator_orca_session_id TEXT,coordinator_orca_session_id_generation INTEGER,consumer_generation INTEGER,legacy INTEGER); PRAGMA user_version=43');
    nativeDb.exec(`
      CREATE TABLE tasks(id TEXT PRIMARY KEY,run_id TEXT,spec TEXT,status TEXT,result TEXT,created_by_terminal_handle TEXT,created_by_pane_key TEXT,created_by_process_incarnation TEXT,created_by_run_generation INTEGER);
      CREATE TABLE mutation_caller_identities(transport TEXT PRIMARY KEY,caller_fingerprint TEXT);
      INSERT INTO mutation_caller_identities VALUES('local_authenticated_transport','fixture-fingerprint');
      CREATE TABLE mutation_receipts(caller_fingerprint TEXT,request_id TEXT,method TEXT,payload_hash TEXT,state TEXT,receipt TEXT,PRIMARY KEY(caller_fingerprint,request_id));
      CREATE TABLE dispatch_contexts(id TEXT PRIMARY KEY,run_id TEXT,task_id TEXT,creator_handle TEXT,creator_pane_key TEXT,creator_orca_session_id TEXT,creator_dispatch_id TEXT,assignee_handle TEXT,assignee_pane_key TEXT,assignee_orca_session_id TEXT,process_incarnation TEXT,host_scope TEXT,status TEXT,consumer_generation INTEGER,depth INTEGER DEFAULT 1);
      CREATE TABLE worker_dispatches(dispatch_id TEXT PRIMARY KEY,worktree_id TEXT,agent_terminal_handle TEXT,state TEXT,runtime_epoch TEXT,start_options TEXT);
      CREATE TABLE attempt_observation_facts(id TEXT PRIMARY KEY,dispatch_id TEXT,task_id TEXT,authority_id TEXT,facet TEXT,payload TEXT);
      CREATE TABLE messages(id TEXT PRIMARY KEY,run_id TEXT,from_handle TEXT,sender_pane_key TEXT,type TEXT,body TEXT,payload TEXT);
    `);
    // Scripted supervisor/provider acts only at the fake native boundary. Product service,
    // SQLite admission and native evidence reader remain real; no public snapshot injection.
    const canonical = value => Array.isArray(value) ? value.map(canonical) : value && typeof value === 'object' ? Object.fromEntries(Object.keys(value).sort().filter(key => value[key] !== undefined).map(key => [key, canonical(value[key])])) : value;
    const receipt = (work, requestId, method, params, value) => {
      const owner = work.instance, normalized = { ...params };
      if (owner.kind === 'structured') normalized.__orcaCallerOrcaSessionId = owner.sessionId;
      if (owner.paneKey) for (const key of ['from', 'callerTerminalHandle']) if (typeof normalized[key] === 'string') normalized[key] = { paneKey: owner.paneKey };
      const hash = createHash('sha256').update(JSON.stringify(canonical({ method, params: normalized }))).digest('hex');
      nativeDb.prepare('INSERT INTO mutation_receipts VALUES (?,?,?,?,?,?)').run('fixture-fingerprint', requestId, method, hash, 'completed', JSON.stringify(value));
    };
    const supervisorInput = (work, text) => {
      if(mode?.startsWith('goal-lifecycle')){
        if(!text.startsWith('TEAM_DISPATCH_PROTOCOL\n')&&!text.startsWith('TEAM_GOAL_REWORK\n'))return;
        const p=store.readDispatchProtocol(work.id),previous=store.deliveryProjection(work.id).delivery;
        const id='delivery-'+work.id+'-'+(previous?previous.revision+1:1),spec=JSON.stringify({protocol:'team-delivery/v1',workId:work.id,token:p.token,generation:p.generation,supervisorMemberId:work.supervisorMemberId,previousDeliveryId:previous?.id??null,summary:previous?'Corrected audit <script>':'Audit delivered <script>',evidenceRefs:['report.md','tests:passed'],attemptIds:[]}),task={id,run_id:work.run.id,spec,status:'ready'};
        const owner=work.instance,from=owner.kind==='structured'?'orca_session_id:'+owner.sessionId:owner.handle;
        nativeDb.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)').run(id,work.run.id,spec,'ready',null,owner.kind==='terminal'?owner.handle:null,owner.kind==='terminal'?owner.paneKey:null,owner.kind==='terminal'?owner.processIncarnation:null,owner.kind==='terminal'?p.generation:null);
        receipt(work,'create-'+id,'orchestration.taskCreate',{spec,run:work.run.id,callerTerminalHandle:from},{task});
        if(mode==='goal-lifecycle-staffing'&&!previous){
          const proposalId='optional-reviewer',proposalSpec=JSON.stringify({protocol:'team-questions/v1',kind:'staffing-proposal',workId:work.id,token:p.token,generation:p.generation,appQuestionId:proposalId,configVersion:work.configVersion,roleVersion:1,proposingManagerId:work.supervisorMemberId,member:{name:'Optional reviewer <script>',boss:work.supervisorMemberId,brief:'Review sources.',habits:'',collaboration:'Report directly.',agent:'claude',model:'default',effort:'default'},rationale:'Optional review before delivery.',affectedTaskKeys:[]}),proposalTask={id:proposalId,run_id:work.run.id,spec:proposalSpec,status:'ready'};
          nativeDb.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)').run(proposalId,work.run.id,proposalSpec,'ready',null,null,null,null,null);
          receipt(work,'create-'+proposalId,'orchestration.taskCreate',{spec:proposalSpec,run:work.run.id,callerTerminalHandle:from},{task:proposalTask});
        }
        return;
      }
      if (!mode?.startsWith('dispatch-')) return;
      const owner = work.instance, from = owner.kind === 'structured' ? 'orca_session_id:' + owner.sessionId : owner.handle;
      if (text.startsWith('TEAM_DISPATCH_PROTOCOL\n')) {
        const protocol = JSON.parse(text.slice('TEAM_DISPATCH_PROTOCOL\n'.length));
        const children=mode==='dispatch-scheduling'?protocol.children:protocol.children.slice(0,1);
        for(const [index,member] of children.entries()){
        const spec = JSON.stringify({ protocol: protocol.protocol, workerRules: protocol.workerRules, workId: work.id, token: protocol.token, generation: protocol.generation, taskKey: mode==='dispatch-scheduling'?['edit-source','overlap-source','independent-docs'][index]:'inspect-checkout', memberId: member.memberId, configVersion: protocol.configVersion, roleVersion: member.roleVersion, role: member.role, writeScope: mode==='dispatch-scheduling'?[{path:index===0?'src':index===1?'src/app.js':'docs/readme.md',kind:index===0?'directory':'file'}]:[], instruction: 'Inspect checkout <script> safely' });
        const task = { id: 'native-task-fixture-'+(mode==='dispatch-hierarchy'?work.id+'-':'')+index, run_id: work.run.id, spec, status: 'ready', result: null };
        nativeDb.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)').run(task.id, work.run.id, spec, 'ready', null, owner.kind === 'terminal' ? owner.handle : null, owner.kind === 'terminal' ? owner.paneKey : null, owner.kind === 'terminal' ? owner.processIncarnation : null, owner.kind === 'terminal' ? protocol.generation : null);
        receipt(work, 'create-task-fixture-'+(mode==='dispatch-hierarchy'?work.id+'-':'')+index, 'orchestration.taskCreate', { spec, run: work.run.id, callerTerminalHandle: from }, { task });
        if(mode==='dispatch-withdrawal'){
          const malformed=JSON.parse(spec);delete malformed.workerRules;
          const original={...task,id:'malformed-fixture',spec:JSON.stringify(malformed)};
          nativeDb.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)').run(original.id,work.run.id,original.spec,'ready',null,null,null,null,null);
          receipt(work,'create-malformed','orchestration.taskCreate',{spec:original.spec,run:work.run.id,callerTerminalHandle:from},{task:original});
          const result=JSON.stringify({protocol:'team-intent-withdrawal/v1',workId:work.id,token:protocol.token,generation:protocol.generation,supervisorMemberId:work.supervisorMemberId,nativeTaskId:original.id,taskKey:malformed.taskKey,memberId:member.memberId,replacementNativeTaskId:task.id,reason:'missing-worker-rules'});
          nativeDb.prepare("UPDATE tasks SET status='failed',result=? WHERE id=?").run(result,original.id);
          receipt(work,'withdraw-malformed','orchestration.taskUpdate',{id:original.id,status:'failed',result,run:work.run.id,callerTerminalHandle:from},{task:{...original,status:'failed',result}});
        }

        }
      }
      if(mode==='dispatch-staffing'&&text.startsWith('TEAM_DISPATCH_PROTOCOL\n')){
        const p=JSON.parse(text.slice(text.indexOf('\n')+1)),spec=JSON.stringify({protocol:'team-questions/v1',kind:'staffing-proposal',workId:work.id,token:p.token,generation:p.generation,appQuestionId:'reviewer-proposal',configVersion:p.configVersion,roleVersion:1,proposingManagerId:work.supervisorMemberId,member:{name:'Independent reviewer <script>',boss:work.supervisorMemberId,brief:'Review sources.',habits:'',collaboration:'Report directly.',agent:'claude',model:'default',effort:'default'},rationale:'Need independent review.',affectedTaskKeys:[]}),task={id:'staffing-fixture',run_id:work.run.id,spec,status:'ready'};
        nativeDb.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)').run(task.id,work.run.id,spec,'ready',null,owner.kind==='terminal'?owner.handle:null,owner.kind==='terminal'?owner.paneKey:null,owner.kind==='terminal'?owner.processIncarnation:null,owner.kind==='terminal'?p.generation:null);
        receipt(work,'staffing-fixture-create','orchestration.taskCreate',{spec,run:work.run.id,callerTerminalHandle:from},{task});
      }
      if (mode.startsWith('dispatch-question') && text.startsWith('TEAM_DISPATCH_PROTOCOL\n')) {
        const p=JSON.parse(text.slice(text.indexOf('\n')+1)),spec=JSON.stringify({protocol:'team-questions/v1',kind:'user-question',workId:work.id,token:p.token,generation:p.generation,appQuestionId:'scope-choice',summary:'Choose scope <script>',options:['Focused','Full'],blockingTaskKeys:[]});
        const task={id:'question-fixture',run_id:work.run.id,spec,status:'ready'};
        nativeDb.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)').run(task.id,work.run.id,spec,'ready',null,owner.kind==='terminal'?owner.handle:null,owner.kind==='terminal'?owner.paneKey:null,owner.kind==='terminal'?owner.processIncarnation:null,owner.kind==='terminal'?p.generation:null);
        receipt(work,'question-fixture-create','orchestration.taskCreate',{spec,run:work.run.id,callerTerminalHandle:from},{task});
      }
      if (mode==='dispatch-question-unknown' && text.startsWith('TEAM_USER_ANSWER\n')) throw Error('Lost answer receipt');
      if (text.startsWith('TEAM_DISPATCH_PERMIT\n')) {
        const permit = JSON.parse(text.slice('TEAM_DISPATCH_PERMIT\n'.length));
        const attempt = store.listDispatches(work.id).find(row => row.id === permit.attemptId);
        assert.equal(attempt.status, 'admitted', 'Admission must be durable before the fake supervisor receives permission');
        assert.equal(attempt.memberId, permit.memberId);
        if(mode==='dispatch-queued')return;
        if (mode === 'dispatch-unknown') throw Error('Native start evidence unavailable');
        const dispatchId = 'dispatch-'+permit.nativeTaskId, chat=permit.startParams.terminal?.startsWith('orca_session_id:'),handle = chat?permit.startParams.terminal:'structworker_'+permit.nativeTaskId, paneKey = chat?null:'child-tab:'+permit.nativeTaskId;
        const complete = !['dispatch-running','dispatch-scheduling','dispatch-hierarchy','dispatch-stop-success','dispatch-stop-unknown','dispatch-stop-unsupported'].includes(mode), outcome = mode === 'dispatch-failed' ? 'failed' : 'succeeded';
        nativeDb.prepare('INSERT INTO dispatch_contexts VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)').run(dispatchId, work.run.id, permit.nativeTaskId, owner.kind === 'terminal' ? owner.handle : null, owner.kind === 'terminal' ? owner.paneKey : null, owner.kind === 'structured' ? owner.sessionId : null, work.parent?.dispatchId??null, handle, paneKey, chat?permit.startParams.terminal.slice('orca_session_id:'.length):permit.startParams.agent + '_child_'+permit.nativeTaskId, chat?null:'child-instance', JSON.stringify({ kind: 'local', hostId: 'local' }), complete ? outcome === 'succeeded' ? 'completed' : 'failed' : 'dispatched', permit.generation, work.parent?2:1);
        nativeDb.prepare('INSERT INTO worker_dispatches VALUES (?,?,?,?,?,?)').run(dispatchId, work.scope.workspaceId, handle, complete ? outcome : 'ready', 'fixture-runtime', JSON.stringify({ resolvedWorktreeId: work.scope.workspaceId, agent: permit.startParams.agent, worktree: work.scope.workspaceId }));
        nativeDb.prepare("UPDATE tasks SET status='dispatched' WHERE id=?").run(permit.nativeTaskId);
        receipt(work, 'start-'+permit.nativeTaskId, 'orchestration.workerStart', { ...permit.startParams, from, devMode: false }, { runId: work.run.id, taskId: permit.nativeTaskId, dispatchId, state: 'ready' });
        if (complete) {
          nativeDb.prepare('INSERT INTO messages VALUES (?,?,?,?,?,?,?)').run('report-fixture', work.run.id, handle, paneKey, 'worker_done', outcome === 'succeeded' ? 'Checkout evidence <b>verified</b>' : 'Checkout verification failed', JSON.stringify({ taskId: permit.nativeTaskId, dispatchId, outcome }));
          nativeDb.prepare('INSERT INTO attempt_observation_facts VALUES (?,?,?,?,?,?)').run('worker_report:report-fixture', dispatchId, permit.nativeTaskId, 'run_home:' + work.run.id, 'worker_report', JSON.stringify({ status: 'accepted', outcome, reportId: 'worker_report:report-fixture' }));
          if(mode==='dispatch-report-question'){
            const p=store.readDispatchProtocol(work.id),body={protocol:'team-questions/v1',kind:'user-question',workId:work.id,token:p.token,generation:p.generation,appQuestionId:'report-choice',summary:'Accept the observed QA result?',options:['Accept observed result'],blockingTaskKeys:[attempt.taskKey],evidence:['worker_report:report-fixture'],origin:{attemptId:attempt.id,dispatchId,nativeTaskId:attempt.nativeTaskId,messageId:'report-fixture'}},spec=JSON.stringify(body),task={id:'report-question-fixture',run_id:work.run.id,spec,status:'ready'};
            nativeDb.prepare('INSERT INTO tasks VALUES (?,?,?,?,?,?,?,?,?)').run(task.id,work.run.id,spec,'ready',null,owner.kind==='terminal'?owner.handle:null,owner.kind==='terminal'?owner.paneKey:null,owner.kind==='terminal'?owner.processIncarnation:null,owner.kind==='terminal'?p.generation:null);
            receipt(work,'create-report-question','orchestration.taskCreate',{spec,run:work.run.id,callerTerminalHandle:from},{task});
            // Compatibility fixture: saved old question/zero-effect answer through public persistence.
            store.ingestQuestion(work.id,{spec:body,nativeTaskId:task.id,requestId:'create-report-question',payloadHash:nativeDb.prepare("SELECT payload_hash FROM mutation_receipts WHERE request_id='create-report-question'").get().payload_hash});
            store.queueQuestionAnswer({workId:work.id,questionId:body.appQuestionId,questionRevision:1,answerId:'legacy-blocked-answer',body:'Accept observed result; do not retry',supplement:false});
            store.updateQuestion(work.id,body.appQuestionId,q=>Object.assign(q.answers[0],{state:'blocked',detail:'Original native question is closed, answered or unverified; this answer cannot resume it.'}));
          }
          if (['dispatch-accepted','dispatch-rework','dispatch-missing-review'].includes(mode)) {
            const result = JSON.stringify({protocol:'team-review/v1',workId:work.id,token:attempt.token,generation:permit.generation,taskKey:attempt.taskKey,attemptId:attempt.id,nativeTaskId:attempt.nativeTaskId,dispatchId,reviewToken:permit.reviewToken,reviewerMemberId:work.supervisorMemberId,decision:mode==='dispatch-rework'?'rework':'accept',evidenceRefs:mode==='dispatch-missing-review'?[]:['worker_report:report-fixture','test:checkout'],summary:'Supervisor checked <b>validation</b>.'});
            const task={...nativeDb.prepare('SELECT * FROM tasks WHERE id=?').get(attempt.nativeTaskId),status:'completed',result};
            nativeDb.prepare('UPDATE tasks SET status=?,result=? WHERE id=?').run('completed',result,attempt.nativeTaskId);
            receipt(work,'review-task-fixture','orchestration.taskUpdate',{id:attempt.nativeTaskId,status:'completed',result,run:work.run.id,callerTerminalHandle:from},{task});
          }

        }
      }
    };
    const runtime = async (method, params, envelope) => {
      if(method==='orchestration.workerStop'){
        if(mode==='dispatch-stop-unsupported')throw Object.assign(Error('Native worker stop is unsupported by this host.'),{native:true,code:'method_not_supported'});
        assert.match(envelope.orchestrationRequestId,/^[a-f0-9-]{36}$/);assert.deepEqual(Object.keys(params),['dispatch']);
        return {dispatchId:params.dispatch,state:mode==='dispatch-stop-unknown'?'stop_unknown':'stopped',processAction:'closed_agent_terminal',close:{ptyKilled:mode!=='dispatch-stop-unknown'}};
      }
      if (method === 'status.get') return { runtimeId: runtimeEpoch, capabilities: [...(mode==='dispatch-queued'?['agent-session.queued-messages.v1']:[]),'orchestration.contract.v1', 'agent-session.structured.v1', 'terminal.prompt-delivery.v1', 'agent.launch.v2', 'agent.launch.replay-required.v1', 'agent.launch.prompt-carry.v1', 'agent-session.structured.registered-agents.v1'] };
      if (method === 'worktree.show') return { worktree: { id: params.worktree.replace(/^id:/, ''), path:profile, hostId: host } };
      if (method === 'settings.get') return { settings: { disabledTuiAgents: [] } };
      if (method === 'ssh.getState') return { state: { status: 'connected', connectionGeneration: 1 } };
      if (method.startsWith('preflight.')) return ['codex', 'claude'];
      if (method === 'terminal.list') return { terminals: mode === 'capabilities-no-session' ? [] : [{ handle: 'existing-cli', incarnationId: 'existing-instance', worktreeId: params.worktree.replace(/^id:/, ''), executionHostId: host, connected: true, agentIdentity: 'codex' }] };
      if (method === 'session.tabs.list') return { worktree: params.worktree.replace(/^id:/, ''), tabs: mode==='terminal-context'?[...launches.values()].map(row=>{const [parentTabId,leafId]=row.outcome.paneKey.split(':'),handle=row.outcome.handle;return {type:'terminal',parentTabId,leafId,ptyId:'pty-'+handle,incarnationId:'instance-'+handle,agentStatus:{terminalHandle:handle,agentType:agents.get(handle),providerSession:{key:'session_id',id:handle,transcriptPath:join(profile,handle+'.jsonl')}}};}):[] };
      if(method==='agentSession.handoffStatus')return {owner:sessionIds.has(params.sessionId)?'native':'none',phase:'idle',stage:null};
      if (method === 'agentSession.agents') return { agents: [] };
      if (method === 'agentSession.createSupport') return { supported: true, seedOptions: {} };
      if (method === 'agentSession.modelCatalog') return { origin: 'probe', fetchedAt: Date.now(), models: [{ id: params.agent === 'claude' ? 'claude-model' : 'my-model', label: 'Fixture host model', isDefault: false, efforts: (params.agent === 'claude' ? ['low', 'max'] : ['high', 'ultra']).map(value => ({ value, label: value })) }] };
      if (method === 'agent.launchReplay') {
        if(mode==='depth-local'){const operation=store.listOperations().find(o=>o.nativeRequest.operationId===params.operationId),team=store.readSnapshot().teams.find(t=>t.id===operation?.teamId);assert.ok(nestedDepth>=requiredDispatchDepth(team.members),'native dispatch depth must be ready before any member launch');}
        if (launches.has(params.operationId)) return launches.get(params.operationId);
        creates++;
        if(mode==='launch-reconciled'){
          const pending=store.readSnapshot().teams.flatMap(team=>Object.values(team.launch?.members??{})).find(row=>store.readOperation(row.requestId)?.nativeRequest.operationId===params.operationId);
          assert.ok(pending);await executor.execute({op:'load'});
          assert.match(store.readOperation(pending.requestId).error,/ledger row is absent/);
        }
        if (mode === 'partial' || mode === 'launch-unknown' || mode === 'roster-partial' && creates === 2) throw Error('Agent launch outcome unknown');
        const structured = mode?.startsWith('roster-') || mode?.startsWith('idle-replacement') || mode?.startsWith('goal-lifecycle') || mode === 'structured' || (mode?.startsWith('dispatch-') && mode !== 'dispatch-reverse');
        const result = { worktreeId: params.target.worktree.replace(/^id:/, ''), outcome: structured ? { kind: 'structured', handle: `chat-${creates}`, sessionId: `codex:fixture-${creates}` } : { kind: 'terminal', handle: `created-member-${creates}`, paneKey: `tab-${creates}:leaf-${creates}` }, receipt: { mode: structured ? 'structured' : 'terminal', preferred: structured ? 'structured' : 'terminal', reason: 'user_default', detail: 'Fixture native mode' }, prompt: { delivery: 'submit', outcome: structured ? 'journaled' : 'handed-to-terminal', ...(structured ? { messageId: 'message-1' } : {}) } };
        if(mode==='terminal-context'){
          const handle=result.outcome.handle,rows=params.agent==='codex'?[{type:'session_meta',payload:{id:handle,cwd:profile}},{type:'event_msg',timestamp:new Date().toISOString(),payload:{type:'token_count',info:{last_token_usage:{total_tokens:25000},total_token_usage:{total_tokens:999999},model_context_window:100000}}}]:[{type:'assistant',sessionId:handle,cwd:profile,timestamp:new Date().toISOString(),message:{model:'fixture-model',usage:{input_tokens:1000,cache_read_input_tokens:39000,output_tokens:5000}}}];
          await writeFile(join(profile,handle+'.jsonl'),rows.map(r=>JSON.stringify(r)).join('\n')+'\n');
        }
        launches.set(params.operationId, result); agents.set(result.outcome.handle, params.agent); if (structured) sessionIds.add(result.outcome.sessionId); if(mode?.startsWith('idle-replacement'))journal.prepare('INSERT OR REPLACE INTO agent_session_records VALUES(?,?)').run(result.outcome.sessionId,JSON.stringify({schemaVersion:2,sessionId:result.outcome.sessionId,provider:params.agent,location:{workspaceId:result.worktreeId,executionHostId:host},lease:{sessionId:result.outcome.sessionId,runtimeFence:7,claimStatus:'live',ownerProcess:{pid:1,hostId:'local',spawnToken:'fixture-owner'}}})); return result;
      }
      const launch = [...launches.values()].find(row => params?.terminal !== undefined && row.outcome.handle === params.terminal || params?.sessionId !== undefined && row.outcome.sessionId === params.sessionId);
      if (method === 'terminal.show' && launch) { const [tabId, leafId] = launch.outcome.paneKey.split(':'); return { terminal: { handle: params.terminal, worktreeId: launch.worktreeId, worktreePath: profile, executionHostId: host, tabId, leafId, connected: true, writable: true, incarnationId: 'instance-' + params.terminal, ptyId: 'pty-' + params.terminal, agentIdentity: agents.get(params.terminal) } }; }
      if (method === 'terminal.rename') { title = params.title; return { rename: { handle: params.terminal, title, tabId: 'tab-1' } }; }
      if(method==='terminal.wait')return {wait:{handle:params.terminal,condition:params.for,satisfied:true,status:'running',exitCode:null}};
      if (method === 'terminal.agentStatus') return { agentStatus: { handle: params.terminal, isRunningAgent: true, status: mode === 'runtime-reconnect-busy'&&runtimeEpoch!=='fixture-runtime' ? 'working' : mode === 'permission' ? 'permission' : 'idle' } };
      if (method === 'terminal.focus') return { focus: { handle: params.terminal } };
      if (method === 'orchestration.sessionAddress') return { orcaSessionId: `orca_session_id:${params.sessionId}` };
      if (method === 'orchestration.partyLocation') { const sessionId = params.address.slice('orca_session_id:'.length), row = [...launches.values()].find(row => row.outcome.sessionId === sessionId); return { location: row ? { kind: 'chat', sessionId, worktreeId: row.worktreeId } : null }; }
      if (method === 'agentSession.reveal' && launch) return { ok: true, sessionId: params.sessionId, workspaceId: launch.worktreeId, agent: agents.get(launch.outcome.handle), readable: true };
      if(method==='agentSession.restartResumable')return {sessions:[...launches.values()].filter(v=>v.outcome.sessionId).map(v=>({sessionId:v.outcome.sessionId,workspaceId:v.worktreeId,executionHostId:host,agent:agents.get(v.outcome.handle)}))};
      if(method==='agentSession.restartContinue'){assert.equal(params.sessionIds.length,1);return {continued:[{sessionId:params.sessionIds[0],outcome:'refused'}]};}
      if(mode?.startsWith('roster-')&&method==='agentSession.options')return {current:{model:'reported-model',effort:'high',confirmed:['model','effort']},contextUsage:{current:{used:{kind:'report',usedTokens:40000,windowTokens:100000,capturedAt:Date.now()}}}};
      if(mode?.startsWith('roster-')&&method==='agentSession.currentRequests')return {marker:{sessionId:params.sessionId,version:'00000000-0000-4000-8000-000000000001',owner:'fixture',epoch:'fixture',publisher:'fixture'},json:JSON.stringify(mode==='roster-asking'?[{body:{kind:'question',resolution:{state:'pending'}}}]:[]),nextCursor:null};
      if(mode?.startsWith('roster-')&&method==='agentSession.history')return {ok:true,page:{sessionId:params.sessionId,fence:7,epoch:'fixture',submissions:[],items:[],latestTurn:{turn:{state:mode==='roster-idle'?'completed':'running'}},currentRequests:{sessionId:params.sessionId,version:'00000000-0000-4000-8000-000000000001',owner:'fixture',epoch:'fixture',publisher:'fixture'}}};
      if (method === 'agentSession.history') return { ok: true, page: { sessionId: params.sessionId, fence: 7, submissions: [], items: [], ...(mode?.startsWith('idle-replacement')?{latestTurn:{itemId:'turn-idle',turn:{state:mode==='idle-replacement-busy'?'running':mode==='idle-replacement-unknown'?'unverifiable':'completed'}},queuedMessages:[],backgroundTasks:null}:{}), ...history.get(params.sessionId) } };
      if (method === 'agentSession.send' || method === 'terminal.send') {
        const text = params.body?.blocks?.[0]?.text ?? params.text;
        const dispatchInput = (text?.startsWith('TEAM_SESSION_')&&!text.startsWith('TEAM_SESSION_SETUP')) || text?.startsWith('TEAM_STAFFING_PROPOSAL') || text?.startsWith('TEAM_ROSTER_DELTA\n') || text?.startsWith('TEAM_GOAL_REWORK\n') || text?.startsWith('TEAM_DISPATCH_') || text?.startsWith('TEAM_USER_ANSWER\n') || text?.startsWith('TEAM_FAILURE_SUMMARY_NEEDED\n');
        const work = store.listWorks().flatMap(w=>store.listRunWorks(w.id)).find(row => (dispatchInput || row.input.state === 'sending') && (row.binding.sessionId === params.envelope?.sessionId || row.binding.handle === params.terminal));
        if (!work) throw Error('No durable objective intent');
        const instance = work.instance;
        if (!dispatchInput && mode !== 'objective-no-run') nativeDb.prepare('INSERT INTO runs VALUES (?,?,?,?,?,?,?,?,?)').run('run-' + work.id, work.nativeObjective, 'this_database', instance.kind === 'terminal' ? instance.handle : null, instance.paneKey ?? null, instance.kind === 'structured' ? instance.sessionId : null, 1, 1, 0);
        if (dispatchInput) supervisorInput(work, text);
        if (mode === 'objective-unknown') throw Error('Objective delivery outcome unknown');
        if (method === 'agentSession.send') {
          if(mode==='dispatch-wake-refused'&&!dispatchInput)journal.prepare('INSERT OR REPLACE INTO agent_session_records VALUES(?,?)').run(params.envelope.sessionId,JSON.stringify({schemaVersion:2,sessionId:params.envelope.sessionId,provider:agents.get(work.binding.handle),location:work.scope,lease:{sessionId:params.envelope.sessionId,runtimeFence:7,claimStatus:'released',deathEvidence:{kind:'exit-observed',ownerFence:7,observedAt:Date.now()}}}));
          const messageId = params.envelope.clientOperationId;
          if(mode==='dispatch-queued'&&text.startsWith('TEAM_DISPATCH_PERMIT')){assert.equal(params.delivery,'queue-if-active');return {ok:true,value:{clientMessageId:messageId,queued:{messageId:'queue-'+messageId,state:'waiting',position:1}}};}
          if (!dispatchInput) history.set(params.envelope.sessionId, { submissions: [{ clientMessageId: messageId, dispatchState: 'accepted', providerItemId: 'provider-item' }], latestTurn: { turn: { userItemId: 'orca:' + messageId, turnId: 'turn-one', state: 'running' } } });
          return { ok: true, fence: 7, value: { clientMessageId: messageId, submission: { clientMessageId: messageId, dispatchState: 'pending', providerItemId: null } } };
        }
        return { send: { handle: params.terminal, accepted: true, prompt: { requestId: envelope.orchestrationRequestId, processIncarnation: instance.incarnationId, stages: ['input_accepted', 'turn_started'], observation: 'supported' } } };
      }
      if (method === 'orchestration.runShow') return { run: nativeDb.prepare('SELECT id,objective,consumer_generation FROM runs WHERE id=?').get(params.id) };
      if (method === 'orchestration.taskList') return { tasks: nativeDb.prepare('SELECT id,run_id,status FROM tasks WHERE run_id=?').all(params.run) };
      if (method === 'orchestration.workerRead') return { dispatchId: params.dispatch, source: 'terminal', sourceIdentity: 'fixture-output', sourceExact: true, contentComplete: false, warnings: ['SSH output clipped <img src=x onerror=alert(1)>'], archived: true };
      if (method === 'orchestration.workerShow') {
        const d = nativeDb.prepare('SELECT * FROM dispatch_contexts WHERE id=?').get(params.dispatch), w = nativeDb.prepare('SELECT * FROM worker_dispatches WHERE dispatch_id=?').get(params.dispatch);
        return { dispatch: { id: d.id, runId: d.run_id, taskId: d.task_id, assigneeHandle: d.assignee_handle, assigneePaneKey: d.assignee_pane_key, processIncarnation: d.process_incarnation, hostScope: JSON.parse(d.host_scope), status: d.status }, worker: { dispatchId: d.id, worktreeId: w.worktree_id, agentTerminalHandle: w.agent_terminal_handle, state: w.state, runtimeEpoch: w.runtime_epoch, startOptions: JSON.parse(w.start_options) }, observation: { status: 'live', exactWorker: true }, projection: {} };
      }
      throw Error('Unknown fixture read');
    };
    const botRuntime=mode==='bot-mail'?botFixture(nativeDb):null;
    executor = createExecutor({ call: async () => ({ value: null }) }, cli, { store, internalKey, userData: profile, claudeContextOptions:{configDir:join(profile,'claude'),helperPath:resolve('claude-statusline.cjs'),executable:process.execPath,electron:false,platform:'darwin'}, nativeRpc: runtime });
    return { profile, store, executor, nativeDb, journal, async statuslineUpdate(){
      if(mode!=='terminal-context')return;
      // Simulate a real CLI statusline callback at the provider boundary. The
      // installed helper, settings, binding checks and reader are production code.
      const bridge=join(profile,'claude','team-orchestrator-orca');
      for(const launch of launches.values()){
        const handle=launch.outcome.handle;if(agents.get(handle)!=='claude')continue;
        const payload={session_id:handle,transcript_path:join(profile,handle+'.jsonl'),cwd:profile,model:{id:'fixture-model[1m]'},context_window:{context_window_size:1000000,used_percentage:4,current_usage:{input_tokens:1000,cache_read_input_tokens:39000,output_tokens:5000}}};
        await new Promise((resolve,reject)=>{const child=spawn(process.execPath,[join(bridge,'statusline.cjs'),join(bridge,'bridge.json')],{env:{...process.env,ORCA_PANE_KEY:launch.outcome.paneKey,CLAUDE_JOB_DIR:''},stdio:['pipe','ignore','ignore']});child.on('error',reject);child.on('close',code=>code?reject(Error('Fixture statusline failed')):resolve());child.stdin.end(JSON.stringify(payload));});
      }
    },restartDesktop(){runtimeEpoch='fixture-runtime-after-restart';}, async mediate(op, input) {
      if(BOT_OPERATIONS.includes(op)){
        if(!botRuntime)throw Error('Bot discovery is unavailable on this fixture host.');
        const team=store.readSnapshot().teams.find(row=>row.id===input.teamId);
        return mediateBot({op,input,invoke:args=>executor.execute({...args,internalKey}),rpc:botRuntime.api('desk',team),
          paired:(route,method,p)=>{assert.equal(route.environmentId,'pair');assert.equal(route.pairingRevision,1);return botRuntime.api('server',team)(method,p);},
          environments:botRuntime.environments,authority:async()=>{}});
      }
      if(op==='stopMember'||op==='recoverStop'){
        const row=await executor.execute({op:op==='recoverStop'?'_stopRecover':'_stopPrepare',params:input,internalKey}),plan=op==='recoverStop'?row.plan:await executor.execute({op:'_stopValidate',params:{requestId:row.requestId},internalKey});
        if(plan){let receipt,error;try{receipt=await runtime(plan.method,plan.params,plan.envelope);}catch(e){error={message:e.message,native:e.native===true,code:e.code};}await executor.execute({op:'_stopSettle',params:{requestId:row.requestId,receipt,error},internalKey});}
        return executor.execute({op:'load'});
      }
      const result = await mediateOperation({ op, input, invoke: args => executor.execute({ ...args, internalKey }), rpc: runtime, authority: async () => {},ensureDepth:plan=>ensureDispatchDepth(plan,{authority:async()=>{},getSettings:()=>({nestedWorkerMaxDepth:nestedDepth}),setSettings:value=>{assert.deepEqual(value,{nestedWorkerMaxDepth:2});if(mode==='depth-denied')throw Error('Native dispatch depth setting refused');nestedDepth=value.nestedWorkerMaxDepth;return {nestedWorkerMaxDepth:nestedDepth};}}) });
      return result.value;
    } };
  })());
  return fixtures.get(id);
}
const csp = "default-src 'none'; connect-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Orca plugin test host</title><style>body{margin:0;background:#12161d}iframe{display:block;border:0;width:100%;height:100vh}</style></head><body><iframe id="panel" title="Team Orchestrator" sandbox="allow-scripts"></iframe><script>
const frame=document.getElementById('panel');window.bridgeCalls=[];
const fixtureId=localStorage.getItem('fixtureId')||crypto.randomUUID();localStorage.setItem('fixtureId',fixtureId);
window.addEventListener('message',async event=>{
 if(event.source!==frame.contentWindow||event.data?.type!=='orca-panel-action')return;
 const {requestId,action,params}=event.data;window.bridgeCalls.push({action,params});
 const mode=new URLSearchParams(location.search).get('mode');
 const reply=result=>frame.contentWindow.postMessage({type:'orca-panel-action-result',requestId,...result},'*');
 const message=params?.teamWorker;
 if(action!=='workspace.readContext'||message?.protocol!==1||!['team.control','team.initialise'].includes(message.commandId))return reply({ok:false,errorCode:'invalid_params',error:'Unsupported worker envelope'});
 if(mode==='unpatched')return reply({ok:true,value:{displayName:'Stock context'}});
 if(mode==='timeout'||(mode==='create-timeout'&&message.args?.op==='start'))return;
 try{const result=await fetch('/rpc',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({fixtureId,mode,message})});reply(await result.json());}
 catch(error){reply({ok:false,error:error.message});}
});
fetch('/panel.html').then(r=>r.text()).then(html=>{frame.srcdoc=html.replace('<head>',${JSON.stringify(`<head><meta http-equiv="Content-Security-Policy" content="${csp}">`)});});
</script></body></html>`;
http.createServer(async (req, res) => {
  const path = req.url?.split('?')[0];
  if (path === '/rpc' && req.method === 'POST') {
    try {
      let body = ''; for await (const chunk of req) { body += chunk; if (Buffer.byteLength(body) > 1024 * 1024 + 8192) throw Error('Fixture request too large'); }
      const { fixtureId, mode, message } = JSON.parse(body);
      const reply = value => { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: true, value })); };
      if (message.commandId === 'team.initialise') return reply({ ready: true });
      if (mode === 'incompatible-host') return reply({ nonce: message.nonce, ready: false, platform: 'darwin', workerPid: 1234, code: 'runtime_capability_missing', detail: 'Orca is missing required interfaces: agent.launch.replay-required.v1.' });
      const { op, params = {} } = message.args;
      if (op === 'ping') return reply({ nonce: message.nonce, ready: true, platform: 'darwin', appVersion: '1.4.222', workerPid: 1234 });
      if (mode === 'read-error' && op === 'load') throw Error('Team database damaged. Original data has been preserved.');
      if (mode === 'write-error' && ['createTeam', 'updateRole', 'updateSettings'].includes(op)) throw Error('Disk full');
      if (op === 'context' && mode === 'no-workspace') return reply(null);
      const f = await fixture(fixtureId, mode);
      if(mode?.startsWith('runtime-reconnect')&&op==='checkWork')f.restartDesktop();
      if(op==='storageRecovery')return reply(await inspectTeamStorage({userData:f.profile}));
      if(mode==='goal-lifecycle-observe'&&op==='decideWork')for(let n=0;n<2;n++)await f.executor.execute({op:'checkWork',params:{workId:params.workId}}); // Background checks after the UI captured its decision version.

      if ([...BOT_OPERATIONS,'saveStaffing','stopMember','recoverStop','decideWork', 'startNextGoal', 'capabilities', 'launchSupervisor', 'recoverLaunch', 'openMember','replaceMember'].includes(op)) return reply(await f.mediate(op, params));
      const result=await f.executor.execute({ op, params, workspaceId: mode === 'folder' ? 'folder:/fixture/folder' : 'repo::/fixture/project' });
      if(op==='claudeContext'&&params.enabled===true)await f.statuslineUpdate();
      return reply(result);
    } catch (error) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify({ ok: false, errorCode: error.code??'action_failed', error: error.message })); }
  } else if (path === '/panel.html') {
    try { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(await readFile(new URL('../panel.html', import.meta.url))); }
    catch { res.writeHead(500); res.end('Run npm run build first.'); }
  } else if (path === '/') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(html); }
  else { res.writeHead(404); res.end(); }
}).listen(port, '127.0.0.1', () => console.log(`Sandbox test host: http://127.0.0.1:${port}`));
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, async () => {
  for (const promise of fixtures.values()) { const f = await promise; f.executor.stopWork(); f.nativeDb.close();f.journal.close(); f.store.close(); await rm(f.profile, { recursive: true, force: true }); }
  process.exit(0);
});
