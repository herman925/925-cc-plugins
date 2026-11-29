// Read-only presentation of existing native observations. No inbox consumption,
// task admission, retry, acceptance or gate resolution belongs in this module.
export const TASK_LABELS = Object.freeze({
  pending: 'Pending', ready: 'Ready', dispatched: 'Running',
  completed: 'Execution complete', failed: 'Failed', blocked: 'Blocked'
});
const text = (value, max = 240) => typeof value === 'string' ? value.slice(0, max) : '';
function verifiedChain(run, work, byId) {
  const seen = new Set();
  for (let current = run; current && !seen.has(current.id); ) {
    seen.add(current.id);
    if(current.run?.state !== 'verified')return false;
    if(current.id === work.id)return work.run?.state === 'verified' &&
      current.run.id === work.run.id && current.run.consumerGeneration === work.run.consumerGeneration && !current.parent;
    const parent = byId.get(current.parent?.workId);
    if(!parent || parent.run?.id !== current.parent.runId || parent.run?.consumerGeneration !== current.parent.generation)return false;
    current = parent;
  }
  return false;
}
export function taskSnapshotRows(tasks, runId) {
  if (!Array.isArray(tasks)) throw Error('Native Task snapshot is unavailable.');
  const ids = new Set();
  return tasks.map(task => {
    if (!task || task.run_id !== runId || typeof task.id !== 'string' || !task.id || task.id.length > 256 || ids.has(task.id))
      throw Error('Native Task snapshot does not match the confirmed Run.');
    ids.add(task.id);
    const dependencies = Array.isArray(task.deps) && task.deps.every(id => typeof id === 'string' && id.length > 0 && id.length <= 256)
      ? [...new Set(task.deps)] : null;
    return {
      id: task.id, status: Object.hasOwn(TASK_LABELS, task.status) ? task.status : 'unknown',
      title: text(task.task_title || task.display_name) || task.id,
      dependencies: dependencies?.slice(0, 20) ?? null,
      ...(dependencies?.length > 20 ? {dependencyCount: dependencies.length} : {}),
      ...(typeof task.dispatch_id === 'string' ? {dispatchId: text(task.dispatch_id, 256)} : {})
    };
  });
}
export function workActivity(works, teamId, now = Date.now()) {
  return (works ?? []).filter(work => work.teamId === teamId && work.status !== 'completed').map(work => {
    const runs = work.nativeRuns?.length ? work.nativeRuns : [work];
    const byId = new Map(runs.map(run => [run.id,run]));
    return {
      id: work.id, objective: work.mode === 'supervisor-session' ? '' : text(work.objective, 800),
      input: work.input?.state ?? 'unknown', processing: work.processing?.state ?? 'unknown',
      runs: runs.map(run => {
        const snapshot = run.id === work.id ? work.snapshot : run.snapshot;
        const at = Date.parse(snapshot?.observedAt), age = now - at;
        const current = byId.size === runs.length && verifiedChain(run,work,byId) && snapshot?.stale === false &&
          snapshot.runId === run.run.id && snapshot.consumerGeneration === run.run.consumerGeneration &&
          Number.isFinite(at) && age >= 0 && age <= 30000;
        const tasks = Array.isArray(snapshot?.tasks) ? snapshot.tasks : [];
        return {
          id: run.id, supervisorMemberId: run.supervisorMemberId, current,
          observedAt: Number.isFinite(at) ? snapshot.observedAt : null,
          detail: text(run.error || (run.run?.state !== 'verified' ? run.run?.detail : ''), 800),
          counts: Object.fromEntries(Object.keys(TASK_LABELS).map(status => [status, tasks.filter(task => task.status === status).length])),
          // Show blocked/failed work first so a long completed list cannot hide it.
          total: tasks.length, tasks: [...tasks].sort((a,b) =>
            (a.status === 'blocked' ? 0 : a.status === 'failed' ? 1 : 2) -
            (b.status === 'blocked' ? 0 : b.status === 'failed' ? 1 : 2)).slice(0, 50).map(task => ({
            id: text(task.id, 256), title: text(task.title) || text(task.id, 256),
            status: Object.hasOwn(TASK_LABELS, task.status) ? task.status : 'unknown',
            dependencies: Array.isArray(task.dependencies) ? task.dependencies.slice(0, 20).map(id => text(id, 256)) : null,
            dependencyCount: task.dependencyCount ?? task.dependencies?.length ?? 0
          }))
        };
      })
    };
  });
}
