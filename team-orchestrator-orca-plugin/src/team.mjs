import {distinctBots, validateBot} from './bot-members.mjs';
export const PRESETS = [
  { label: 'Squad', sketch: '●┬○○○', hint: 'Head + 3 workers', form: { name: 'Squad', structure: 'team', levels: 2, fan: 3, groups: '' } },
  { label: 'All-Purpose Team', sketch: '■┬●●', hint: 'CEO + 2 heads, 4 workers each', form: { name: 'All-Purpose-Team', structure: 'organisation', levels: 3, fan: 4, groups: 'Team 1, Team 2' } },
  { label: 'Tech Team', sketch: '■┬●●●●', hint: 'CEO + 4 heads, 4 workers each', form: { name: 'Tech-Team', structure: 'organisation', levels: 3, fan: 4, groups: 'Dev Team, UI Team, Test Team, Security Team' } }
];
export const DEFAULT_FORM = { ...PRESETS[0].form, purpose: '', sessionMode: false, launchMode: 'on-demand', agents: ['codex', 'codex', 'codex'], models: ['default', 'default', 'default'], efforts: ['default', 'default', 'default'] };
export const SETTINGS = { chart: true, layout: 'stacked' };
export const GLYPHS = { ceo: '■', head: '●', lead: '◇', worker: '○' };

export function cleanName(value) { return value.trim().replace(/\s+/g, '-'); }
function nameValid(value) { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/.test(value); }
export function parseLeadNames(form) {
  if (form.leadNames === undefined || form.leadNames === '') return [];
  if (typeof form.leadNames !== 'string' || form.leadNames.length > 350) throw new Error('Keep lead names within 350 characters.');
  if (!form.leadNames.trim()) return [];
  const names = form.leadNames.split(/[,，]/).map(value => value.trim());
  const expected = form.levels === 3 ? form.leadCount ?? form.fan : 1;
  if (names.length !== expected) throw new Error(`Enter ${expected} lead name${expected === 1 ? '' : 's'} to match Leads; found ${names.length}.`);
  if (names.some(value => !value || value.length > 64 || /[\u0000-\u001f\u007f]/.test(value))) throw new Error('Use 1–64 characters per lead name, with a name between each comma.');
  if (new Set(names.map(value => value.toLowerCase())).size !== names.length) throw new Error('Lead names must be unique.');
  return names;
}
export function leadNameIssue(form) {
  try { parseLeadNames(form); return ''; } catch (error) { return error.message; }
}
export function planTeam(form) {
  if(form.sessionMode!==undefined&&typeof form.sessionMode!=='boolean')throw Error('Invalid team conversation mode.');
  if(form.projectRoleFiles!==undefined&&form.projectRoleFiles!==1)throw Error('Invalid project role file format.');
  if (form.launchMode !== undefined && !['on-demand','all'].includes(form.launchMode)) throw Error('Choose a supported launch mode.');
  for (const key of ['leadCount', 'workersPerLead']) if (form[key] !== undefined && (!Number.isInteger(form[key]) || form[key] < 1 || form[key] > 5)) throw Error('Choose 1–5 leads and 1–5 workers per lead.');
  const name = cleanName(form.name);
  if (!nameValid(name)) throw new Error('Use a team name of 1–64 letters, numbers, underscores or dashes, starting with a letter or number.');
  if (!['team', 'organisation'].includes(form.structure)) throw new Error('Choose a team structure.');
  if (![1, 2, 3].includes(form.levels) || ![1, 2, 3, 4, 5].includes(form.fan)) throw new Error('Choose 1–3 levels and 1–5 reports per manager.');
  if (typeof form.purpose !== 'string' || form.purpose.length > 500) throw new Error('Keep the team function under 500 characters.');
  for (const values of [form.models, form.efforts]) {
    if (!Array.isArray(values) || values.length !== 3 || values.some(value => typeof value !== 'string' || !value || value.length > 120)) throw new Error('Invalid model or effort selection.');
  }
  if (form.models.some((model, i) => model === 'default' && form.efforts[i] !== 'default')) throw new Error('Choose a model before overriding its effort.');
  const agents = form.agents ?? ['codex', 'codex', 'codex'];
  if (!Array.isArray(agents) || agents.length !== 3 || agents.some(agent => !['codex', 'claude'].includes(agent))) throw new Error('Choose Codex or Claude Code for each level.');
  const leadNames = form.structure === 'team' ? parseLeadNames(form) : [];
  const members = [];
  const add = (memberName, team, role, level, boss) => {
    if (members.some(member => member.name.toLowerCase() === memberName.toLowerCase())) throw new Error('Lead names must not duplicate Head or a worker name.');
    const id = `member-${members.length + 1}`;
    const purpose = form.purpose.trim() || 'the team goal';
    const brief = role === 'worker' ? `Execute tasks from ${boss.name} and report back.` : `Own ${purpose}; plan, delegate to direct reports, review results and report to ${boss?.name || 'the user'}.`;
    const member = { id, name: memberName, team, role, level, boss: boss?.id || null, model: form.models[level - 1], effort: form.efforts[level - 1], agent: agents[level - 1], state: 'unassigned', brief };
    members.push(member);
    return member;
  };
  if (form.structure === 'organisation') {
    const groups = form.groups.split(',').map(cleanName);
    if (!groups.length || groups.length > 8 || groups.some(group => !nameValid(group))) throw new Error('Enter 1–8 team names separated by commas.');
    if (new Set(groups.map(group => group.toLowerCase())).size !== groups.length) throw new Error('Team names must be unique.');
    if (groups.some(group => group.toLowerCase() === name.toLowerCase())) throw new Error('Give the organisation and its teams different names.');
    const ceo = add('CEO', name, 'ceo', 1, null);
    for (const group of groups) {
      const head = add(`${group}-Head`, group, 'head', 2, ceo);
      for (let i = 1; i <= (form.workersPerLead ?? form.fan); i++) add(`${group}-Worker-${i}`, group, 'worker', 3, head);
    }
  } else {
    let tier = [add(form.levels < 3 && leadNames.length ? leadNames[0] : 'Head', name, 'head', 1, null)];
    for (let level = 2; level <= form.levels; level++) {
      const next = [];
      tier.forEach((boss, index) => {
        for (let i = 1; i <= (level === form.levels ? form.workersPerLead ?? form.fan : form.leadCount ?? form.fan); i++) {
          const role = level === form.levels ? 'worker' : 'lead';
          const suffix = form.levels === 2 ? `${i}` : `${index + 1}-${i}`;
          const memberName = leadNames.length ? role === 'lead' ? leadNames[i - 1] : `${boss.name}-Worker-${i}` : `${role === 'worker' ? 'Worker' : 'Lead'}-${suffix}`;
          next.push(add(memberName, name, role, level, boss));
        }
      });
      tier = next;
    }
  }
  if (form.bots !== undefined) {
    if (!form.bots || typeof form.bots !== 'object' || Array.isArray(form.bots)) throw Error('Invalid bot roster.');
    for (const [seat, bot] of Object.entries(form.bots)) {
      const member = members.find(row => row.id === seat);
      if (!member) throw Error('The selected bot seat no longer exists.');
      member.bot = validateBot(bot);
    }
    distinctBots(members);
  }
  return { name, purpose: form.purpose.trim(), structure: form.structure, members, configuration: { ...form, agents } };
}

export function addTeam(state, team) {
  const incoming = new Set([team.name, ...team.members.map(member => member.team)].map(name => name.toLowerCase()));
  if (state.teams.some(existing => [existing.name, ...existing.members.map(member => member.team)].some(name => incoming.has(name.toLowerCase())))) throw new Error('A team with this name already exists. Choose a different name; existing teams are never replaced.');
  return { ...state, teams: [...state.teams, team] };
}

export function validateState(value) {
  if (value === null) return { version: 1, teams: [], settings: { ...SETTINGS } };
  if (!value || value.version !== 1 || !Array.isArray(value.teams) || value.teams.length > 100) throw new Error('Saved team data has an unsupported format. It has been left untouched.');
  const string = (s, max = 120) => typeof s === 'string' && s.length > 0 && s.length <= max;
  let validated = { version: 1, teams: [], settings: { ...SETTINGS } };
  for (const team of value.teams) {
    if (!team || !nameValid(team.name) || typeof team.purpose !== 'string' || team.purpose.length > 500 || !['team', 'organisation'].includes(team.structure) || !Array.isArray(team.members) || !team.members.length || team.members.length > 49) throw new Error('Saved team data is invalid. It has been left untouched.');
    distinctBots(team.members);
    const ids = new Set();
    const names = new Set();
    for (const member of team.members) {
      if (!member || !string(member.id) || !string(member.name) || !nameValid(member.team) || !Object.hasOwn(GLYPHS, member.role) || ![1, 2, 3].includes(member.level) || !['codex', 'claude'].includes(member.agent) || member.state !== 'unassigned' || !string(member.model) || !string(member.effort) || !string(member.brief, 1500) || ids.has(member.id) || names.has(member.name.toLowerCase())) throw new Error('Saved member data is invalid. It has been left untouched.');
      if (member.boss !== null && !ids.has(member.boss)) throw new Error('Saved reporting relationships are invalid. It has been left untouched.');
      if (member.boss === null && ids.size !== 0) throw new Error('Saved team has multiple roots. It has been left untouched.');
      if ((member.boss === null && member.level !== 1) || (member.boss !== null && team.members.find(boss => boss.id === member.boss)?.level !== member.level - 1)) throw new Error('Saved hierarchy levels are invalid. It has been left untouched.');
      ids.add(member.id); names.add(member.name.toLowerCase());
    }
    if (team.configuration) {
      const planned = planTeam(team.configuration);
      if (JSON.stringify(planned.members) !== JSON.stringify(team.members) || planned.name !== team.name || planned.purpose !== team.purpose || planned.structure !== team.structure) throw new Error('Saved launch configuration does not match its roster. It has been left untouched.');
    }
    if (team.launch) {
      const request = team.launch;
      if (!['sending', 'accepted', 'rejected', 'unknown'].includes(request.status) || !['on-demand', 'all'].includes(request.mode)) throw new Error('Saved launch request is invalid. It has been left untouched.');
      if (request.native === true) {
        if (!/^[a-f0-9]{64}$/.test(request.workspaceKey) || !request.members || typeof request.members !== 'object' || Array.isArray(request.members)) throw new Error('Saved native launch is invalid. It has been left untouched.');
        for (const [id, receipt] of Object.entries(request.members)) {
          if (!ids.has(id) || !receipt || !['starting', 'created', 'unknown'].includes(receipt.status) || (receipt.error !== undefined && !string(receipt.error, 1500)) || (receipt.status === 'created' && (!string(receipt.terminalId, 1024) || !string(receipt.title, 512) || typeof receipt.briefAccepted !== 'boolean' || (receipt.executionHostId !== null && !string(receipt.executionHostId, 256))))) throw new Error('Saved launch receipt is invalid. It has been left untouched.');
        }
      } else if (!string(request.terminalId, 1024)) throw new Error('Saved launch request is invalid. It has been left untouched.');
    }
    validated = addTeam(validated, team);
  }
  if (value.settings && typeof value.settings.chart === 'boolean' && ['stacked', 'columns'].includes(value.settings.layout)) validated.settings = { chart: value.settings.chart, layout: value.settings.layout };
  return validated;
}

// v2 is deliberately isolated from the prototype KV format. Member IDs and
// saved roles are authoritative; presets describe the initial shape only.
export const emptyTeamState = () => ({ format: 'orca-team-store', version: 2, revision: 0, teams: [], settings: { ...SETTINGS } });
export function validatePersistentState(value) {
  if (!value || value.format !== 'orca-team-store' || value.version !== 2 || !Number.isInteger(value.revision) || value.revision < 0 || !Array.isArray(value.teams) || value.teams.length > 100) throw new Error('Saved team data has an unsupported format. It has been left untouched.');
  const teamIds = new Set(), memberIds = new Set();
  for (const team of value.teams) {
    const uuid = id => typeof id === 'string' && /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/.test(id);
    if (!uuid(team.id) || teamIds.has(team.id) || !Number.isInteger(team.configVersion) || team.configVersion < 1 || !team.scope || !['git', 'folder'].includes(team.scope.kind) || ! /^(local|ssh:[^\s|]+)$/.test(team.scope.executionHostId) || !/^[a-f0-9]{64}$/.test(team.scope.workspaceKey) || typeof team.scope.displayName !== 'string') throw new Error('Saved team identity or project binding is invalid. It has been left untouched.');
    const { configuration, scope, ...roster } = team;
    validateState({ version: 1, teams: [roster] });
    for(const [id,role] of Object.entries(team.botRoles??{})) {
      if(!team.members.some(row=>row.id===id) || !role || !['submitted','recorded','rejected'].includes(role.state)
        || !Number.isInteger(role.configVersion) || role.configVersion<1 || role.configVersion>team.configVersion
        || !/^[0-9]+-[0-9a-f]{32}$/.test(role.operationId) || typeof role.sessionId!=='string' || !role.sessionId) throw Error('Invalid saved bot role delivery.');
    }
    for (const member of team.members) {
      if ((member.preferenceOverride !== undefined && typeof member.preferenceOverride !== 'boolean') || !uuid(member.id) || memberIds.has(member.id) || !Number.isInteger(member.roleVersion) || member.roleVersion < 1 || [member.habits, member.collaboration].some(text => typeof text !== 'string' || text.length > 1500)) throw new Error('Saved role identity/version is invalid. It has been left untouched.');
      memberIds.add(member.id);
    }
    teamIds.add(team.id);
  }
  if (typeof value.settings?.chart !== 'boolean' || !['stacked', 'columns'].includes(value.settings.layout)) throw new Error('Saved display settings are invalid. It has been left untouched.');
  return value;
}
