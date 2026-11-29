// Operations mediated by the host bot broker.
export const BOT_OPERATIONS=Object.freeze(['discoverBots','updateBotRoster','prepareBot','openBot','botActivity']);
// Private worker operations require internal authority and never enter this allowlist.
export const PUBLIC_OPERATIONS=Object.freeze([...BOT_OPERATIONS,'ensureTeamDepth','claudeContext','saveStaffing','requestReplacement','scheduleOrganization','cancelOrganization','storageRecovery','previewHistoryCleanup','applyHistoryCleanup','setAdmission','stopMember','recoverStop','checkStop','rosterStatus','ping', 'context', 'load', 'createTeam', 'submitWork', 'enqueueGoal', 'decideWork', 'startNextGoal', 'answerQuestion', 'wakeMember', 'resolveRecoveryQuestion', 'checkWake', 'decideWake', 'checkHandoff', 'replaceMember', 'checkWork', 'reconnectWork', 'retryObjective', 'updateRole', 'updateSettings', 'launchSupervisor', 'recoverLaunch', 'openMember', 'receipt', 'capabilities', 'updateAgentPreferences']);
export const PUBLIC_BRIDGE_ALIASES=Object.freeze({'workspace.readContext':'context','storage.get':'load'});
// These public operations require the adapter's native broker mediation.
export const BROKERED_PUBLIC_OPERATIONS=Object.freeze([...BOT_OPERATIONS,'ensureTeamDepth','saveStaffing','stopMember','recoverStop','decideWork','startNextGoal','capabilities','launchSupervisor','recoverLaunch','openMember','replaceMember']);
