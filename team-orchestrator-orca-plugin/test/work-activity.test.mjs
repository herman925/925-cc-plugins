import {test} from 'node:test';
import assert from 'node:assert/strict';
import {taskSnapshotRows, workActivity} from '../src/work-activity.mjs';
import {workActivityView} from '../src/work-activity-view.mjs';
import {questionFixture} from './questions-fixture.mjs';
import {createWorkService} from '../src/local/teamwork.mjs';

const now = Date.parse('2026-11-29T12:00:00Z');
function work() {
  return {id:'work', teamId:'team', supervisorMemberId:'head', status:'active',
    objective:'Verify changes', input:{state:'accepted'}, processing:{state:'unknown'},
    run:{id:'run', state:'verified', consumerGeneration:2},
    snapshot:{stale:false,runId:'run',consumerGeneration:2,observedAt:new Date(now).toISOString(),
      tasks:taskSnapshotRows([{id:'task',run_id:'run',task_title:'Review <script>',status:'blocked',deps:['evidence']}],'run')}
  };
}
const team = {id:'team',members:[{id:'head',name:'Head'}]};
test('native projection omits protocol text and results, preserves status and reported dependencies', () => {
  const [row] = taskSnapshotRows([{id:'task',run_id:'run',status:'completed',spec:'PRIVATE_TOKEN',result:'PRIVATE_RESULT',deps:['dep','dep']}],'run');
  assert.deepEqual(row,{id:'task',title:'task',status:'completed',dependencies:['dep']});
  for (const rows of [[{id:'task',run_id:'other'}],[{id:'task',run_id:'run'},{id:'task',run_id:'run'}]])
    assert.throws(() => taskSnapshotRows(rows,'run'),/confirmed Run/);
  assert.equal(taskSnapshotRows([{id:'task',run_id:'run',status:'future-state',deps:'not-reported'}],'run')[0].status,'unknown');
  assert.equal(taskSnapshotRows([{id:'task',run_id:'run'}],'run')[0].dependencies,null);
});
test('activity is team-scoped, read-only, and execution complete is separate from acceptance', () => {
  const row = work(), saved = JSON.stringify(row);
  const html = workActivityView(team,[row,{...row,teamId:'other',objective:'OTHER PROJECT'},{...row,status:'completed',objective:'OLD WORK'}],now);
  assert.match(html,/1 blocked/); assert.match(html,/Declared dependencies: evidence/);
  assert.match(html,/Recorded supervisor input: <strong>Accepted/); assert.match(html,/Recorded processing: <strong>Unknown/);
  assert.match(html,/Execution complete still needs/); assert.doesNotMatch(html,/OTHER PROJECT|OLD WORK|<script>|<button/);
  assert.match(html,/Review &lt;script&gt;/); assert.equal(JSON.stringify(row),saved);
});
for (const [name,change] of [
  ['old time', w => w.snapshot.observedAt = new Date(now-30001).toISOString()],
  ['future time', w => w.snapshot.observedAt = new Date(now+1).toISOString()],
  ['invalid time', w => w.snapshot.observedAt = 'invalid'],
  ['stale flag', w => w.snapshot.stale = true],
  ['fenced owner', w => w.run.state = 'fenced'],
  ['unverified owner', w => w.run.state = 'unverified'],
  ['new generation', w => w.run.consumerGeneration++],
  ['different Run', w => w.snapshot.runId = 'different'],
  ['legacy snapshot', w => delete w.snapshot.consumerGeneration]
]) test(`${name} never presents saved tasks as recent`, () => {
  const row = work(); change(row);
  assert.equal(workActivity([row],'team',now)[0].runs[0].current,false);
  const html = workActivityView(team,[row],now);
  assert.doesNotMatch(html,/Recent observation|class="activity-badge"/);
  assert.match(html,/Last observed: Blocked/);
});
test('missing snapshots are unverified, missing blockers are not guessed and long lists are bounded', () => {
  const row = work(); delete row.snapshot;
  assert.match(workActivityView(team,[row],now),/Unverified/);
  assert.match(workActivityView(team,[],now),/No tracked tasks yet/);
  row.snapshot = work().snapshot;
  row.snapshot.tasks = Array.from({length:75},(_,n) => ({id:'task-'+n,title:'Task',status:'blocked',dependencies:null}));
  const html = workActivityView(team,[row],now);
  assert.match(html,/75 blocked/); assert.match(html,/Showing 50 of 75/);
  assert.match(html,/Blocking reason not reported/); assert.equal((html.match(/data-native-task=/g)||[]).length,50);
});
test('blocked tasks are not hidden behind a long completed list, and dependency metadata is bounded', () => {
  const row = work();
  row.snapshot.tasks = taskSnapshotRows([
    ...Array.from({length:70},(_,n) => ({id:'done-'+n,run_id:'run',status:'completed'})),
    {id:'late-blocker',run_id:'run',status:'blocked',deps:Array.from({length:35},(_,n) => 'dep-'+n)}
  ],'run');
  assert.equal(row.snapshot.tasks.at(-1).dependencies.length,20);
  assert.equal(row.snapshot.tasks.at(-1).dependencyCount,35);
  const html = workActivityView(team,[row],now);
  assert.match(html,/data-native-task="late-blocker"/); assert.match(html,/\(\+15 more\)/);
});
test('a subordinate Run cannot look recent after its parent is fenced or replaced', () => {
  const row = work(), child = {
    id:'child', supervisorMemberId:'lead', run:{id:'child-run',state:'verified',consumerGeneration:1},
    parent:{workId:row.id,runId:'run',generation:2},
    snapshot:{...row.snapshot,runId:'child-run',consumerGeneration:1}
  };
  row.nativeRuns = [{id:row.id,run:{...row.run},supervisorMemberId:'head'},child];
  assert.equal(workActivity([row],'team',now)[0].runs[1].current,true);
  row.run.state = 'fenced';
  assert.equal(workActivity([row],'team',now)[0].runs[1].current,false);
  row.run.state = 'verified'; row.run.consumerGeneration = 3;
  row.nativeRuns[0].run.consumerGeneration = 3;
  assert.equal(workActivity([row],'team',now)[0].runs[1].current,false);
  child.parent.generation = 3;
  assert.equal(workActivity([row],'team',now)[0].runs[1].current,true);
  child.parent.workId = 'missing';
  assert.equal(workActivity([row],'team',now)[0].runs[1].current,false);
  child.parent.workId = 'child'; child.parent.runId = 'child-run'; child.parent.generation = 1;
  assert.equal(workActivity([row],'team',now)[0].runs[1].current,false);
});
for (const kind of ['structured','terminal']) test(`${kind}: native check reaches the public roster snapshot without sending or acknowledging`, async t => {
  const f = await questionFixture(t,{kind});
  f.createIntent(f.store.readDispatchProtocol(f.work.id) ?? {token:'fixture-token'});
  f.db.prepare("UPDATE tasks SET status='blocked'").run();
  let unavailable = false;
  const rpc = async (method,params,...rest) => {
    if(method === 'orchestration.taskList' && unavailable)throw Error('Native observation unavailable');
    const result = await f.rpc(method,params,...rest);
    return method === 'orchestration.taskList'
      ? {tasks:result.tasks.map(task => ({...task,task_title:'Await audit',deps:['audit-evidence']}))} : result;
  };
  const service = createWorkService({store:f.store,rpc,userData:f.profile,consent:async()=>{}});
  const start = f.calls.length;
  await service.check(f.work.id);
  const row = f.store.readSnapshot().works.find(w => w.id === f.work.id);
  assert.equal(row.snapshot.runId,'run-head');
  assert.equal(row.snapshot.consumerGeneration,1);
  assert.equal(workActivity([row],f.team.id)[0].runs[0].counts.blocked,1);
  assert.match(workActivityView(f.team,[row]),/Declared dependencies: audit-evidence/);
  assert.ok(f.calls.slice(start).every(method => !/send|ack|taskCreate|workerStart|gateResolve/.test(method)));
  unavailable = true;
  await service.check(f.work.id);
  const lost = f.store.readSnapshot().works.find(w => w.id === f.work.id);
  assert.equal(lost.snapshot.stale,true);
  assert.equal(lost.snapshot.tasks[0].status,'blocked');
  assert.equal(workActivity([lost],f.team.id)[0].runs[0].current,false);
  unavailable = false;
  await service.check(f.work.id);
  const before = structuredClone(f.store.readCurrentWork(f.work.id).snapshot);
  f.db.prepare('UPDATE runs SET consumer_generation=2,coordinator_orca_session_id_generation=2').run();
  await service.check(f.work.id);
  const changed = f.store.readSnapshot().works.find(w => w.id === f.work.id);
  assert.deepEqual(changed.snapshot,before,'fenced history is retained');
  assert.equal(workActivity([changed],f.team.id)[0].runs[0].current,false);
});
