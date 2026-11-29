import {workActivity, TASK_LABELS} from './work-activity.mjs';
const escape = value => String(value).replace(/[&<>"']/g, c => ({'&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;'})[c]);
const INPUT_LABELS = {not_sent:'Not sent', sending:'Unconfirmed', accepted:'Accepted', queued:'Queued', unknown:'Unknown', rejected:'Rejected'};
function taskView(task, current) {
  const reason = task.dependencies?.length
    ? `Declared dependencies: ${task.dependencies.map(escape).join(', ')}${task.dependencyCount > task.dependencies.length ? ` (+${task.dependencyCount - task.dependencies.length} more)` : ''}`
    : 'Blocking reason not reported. Check with the supervisor.';
  return `<li data-native-task="${escape(task.id)}">
    <div class="task-heading"><span class="task-state" data-state="${escape(task.status)}">${current ? '' : 'Last observed: '}${escape(TASK_LABELS[task.status] || 'Unknown')}</span><strong>${escape(task.title)}</strong></div>
    ${task.status === 'blocked' ? `<p>${reason}</p>` : ''}
    <small class="subtle">${escape(task.id)}</small>
  </li>`;
}
function runView(run, team) {
  const manager = team.members.find(member => member.id === run.supervisorMemberId);
  return `<section class="run-observation" aria-label="${escape(manager?.name || 'Supervisor')} task observation">
    <div class="observation-heading"><strong>${escape(manager?.name || 'Supervisor')}</strong><span class="observation-state ${run.current ? 'recent' : 'stale'}">${run.current ? 'Recent observation' : run.observedAt ? 'Stale observation' : 'Unverified'}</span></div>
    ${run.observedAt ? `<p class="subtle">Last observed <time datetime="${escape(run.observedAt)}">${escape(new Date(run.observedAt).toLocaleString())}</time></p>` : ''}
    ${run.detail ? `<p class="subtle">${escape(run.detail)}</p>` : ''}
    ${run.total ? `<div class="task-counts" aria-label="Observed task counts">${[['blocked','Blocked'],['dispatched','Running'],['ready','Ready'],['completed','Execution complete'],['failed','Failed']].map(([status,label]) => `<span data-task-count="${status}"><strong>${run.counts[status]}</strong> ${label}</span>`).join('')}</div>
      <ul class="observed-tasks">${run.tasks.map(task => taskView(task,run.current)).join('')}</ul>
      ${run.total > run.tasks.length ? `<p class="subtle">Showing ${run.tasks.length} of ${run.total} observed tasks.</p>` : ''}`
      : '<p>No native tasks observed. This does not prove that all work is finished.</p>'}
  </section>`;
}
export function workActivityView(team, works, now = Date.now()) {
  const activity = workActivity(works, team.id, now), runs = activity.flatMap(work => work.runs);
  const blocked = runs.filter(run => run.current).reduce((sum,run) => sum + run.counts.blocked,0);
  const stale = runs.some(run => !run.current);
  return `<details class="work-activity" data-work-activity="${escape(team.id)}">
    <summary>Work activity ${blocked ? `<span class="activity-badge">${blocked} blocked</span>` : ''}${stale ? '<span class="subtle">Observation needs refresh</span>' : ''}</summary>
    <p class="subtle">Native task observations. Execution complete still needs the supervisor’s review. Questions and decisions stay in the supervisor’s session.</p>
    ${!activity.length ? '<p>No tracked tasks yet.</p>' : activity.map(work => `<section class="work-observation" aria-label="Work observation">
      ${work.objective ? `<h3>${escape(work.objective)}</h3>` : ''}
      <div class="work-facts"><span>Recorded supervisor input: <strong>${escape(INPUT_LABELS[work.input] || 'Unknown')}</strong></span><span>Recorded processing: <strong>${work.processing === 'observed' ? 'Observed' : 'Unknown'}</strong></span></div>
      ${work.runs.map(run => runView(run,team)).join('')}
    </section>`).join('')}
  </details>`;
}
