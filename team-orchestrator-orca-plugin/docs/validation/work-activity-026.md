# Native task visibility — 0.1.26

## Map and baseline

Selected from [map #2](https://github.com/herman925/925-cc-plugins/issues/2), active development checkpoint dated 2026-11-14, the Orca-plugin convergence/observation lane and [#153: surface Orca deliveries, blocked tasks and gates](https://github.com/herman925/925-cc-plugins/issues/153). This is the bounded **native task observation** increment, not completion of that decision ticket or full shared-runtime integration.

The fresh topic branch starts at main `80bc66efe0b83a55d6b572ab3b91b45367d4f077` (PR #207). That main already contains the shared completion release (PR #204), the storage-read correction (PR #207), and the Orca plugin's 0.1.25 native roster/session/task foundations. Those existing foundations are distinct from full live acceptance or convergence with the shared Mod/Codex store.

Before this increment, `createWorkService.check` already read the exact native Run and its Tasks, and the project snapshot contained task observations. Roster rendered member activity/context only and ignored those work snapshots. No task blocker was visible there.

## Changed behavior and boundaries

- A launched team's roster card has a **Work activity** disclosure and a badge for recently observed blocked tasks. Expand it for per-supervisor native task counts, bounded titles/IDs, declared dependency IDs, last-observed time, and recorded input/processing facts. Open state and keyboard focus survive refresh.
- The existing owner-checked native observation captures only task metadata, now with Run ID/consumer generation. No raw task spec, protocol token or result is added to the view. Subordinate Run snapshots are projected from their existing records; the root snapshot is not duplicated in the public projection.
- A recent observation requires matching snapshot/Run identity and generation, a verified ancestor chain, and a timestamp no more than 30 seconds old. Future/invalid timestamps, old snapshots without provenance, fenced/replaced/missing parents, and observation failures cannot produce a current blocked badge. Saved task history remains labeled **Last observed**.
- The local display clock ages observations even during a slow host refresh. A read failure retains prior task history; no task/Run is retried, resumed or released by the panel.
- **Input accepted**, **processing observed**, **execution complete**, and supervisor acceptance remain separate. Missing blocker details stay unknown. Dependencies are declared prerequisites, not proof of a specific unresolved gate.
- At most 50 task rows per Run are rendered, prioritizing blocked/failed tasks; 20 dependency IDs per task are retained with an explicit omitted count. Existing native evidence/schema/profile checks are unchanged. No new orchestration table, schema migration, acknowledgement, gate answer or worker-start path was added.

This uses the existing panel entry point: bundled `panel.html` → `createWorkerBridge` → `team.control` / `rosterStatus` → existing executor/project store. The positive browser cases exercise that path with the real service/persistence and a scripted Orca RPC boundary. The stale-response case deliberately ages the returned snapshot; the slow-host case holds the normal refresh request. No new authority is injected.

## Verification

Run locally on 2026-11-29, Windows, Node **26.13.1**:

| Check | Result |
| --- | --- |
| `npm run build` | Passed; self-contained panel and worker rebuilt; package/manifest/display 0.1.26 agree |
| `npm test` | **676 cases: 673 passed, 0 failed, 3 skipped** |
| Focused `node --test test/work-activity.test.mjs` | **16 passed, 0 failed, 0 skipped** |
| Existing Roster browser suite | **28 passed**, within the initial **31/31** browser run that also included the first three activity cases |
| Final activity browser suite, `npx playwright test test/browser/work-activity.spec.mjs --fully-parallel --workers=4` | **4 passed, 0 failed** |
| `npm run test:host` | All three pinned revisions passed: `9fdd90f`, `ff4a51c`, `37c314b`; genuine source/schema/consent/IPC-contract fixtures with inert effects |
| `git diff --check` | Passed |

The three skips are existing platform boundaries: the macOS statusline shell integration, macOS framework fuse fixture, and the Windows symlink/Developer Mode fixture. They are not live provider or PostgreSQL passes.

Coverage includes structured and terminal Run observation, task metadata redaction, distinct accepted-input/unknown-processing states, task-list failure preserving history, generation fencing, parent replacement/missing/cyclic ancestry, legacy/stale/future/invalid timestamps, team isolation, escaping hostile titles, blocked-first row limits, and explicit dependency truncation. Browser checks assert readable 320/960-pixel widths, non-overlapping labels, retained open/focus state, ordinary refresh, stale responses, and aging during a held request. No new panel call answers, acknowledges, retries or starts work.

Visual review found a pre-existing negative `.subtle` margin affecting the new section. Its spacing is locally overridden and covered by browser geometry assertions. Final screenshots were inspected:

- [320-pixel panel section](work-activity-026-320.png)
- [960-pixel panel section](work-activity-026-960.png)

Raw local logs: `%TEMP%/orca-activity-domain-verified-20261129.log`, `%TEMP%/orca-activity-browser-20261129.log`, `%TEMP%/orca-activity-ui-verified-20261129.log`, `%TEMP%/orca-activity-host-20261129.log`.

## Remaining acceptance and work

No live plugin refresh/installation, model task, native gate answer, inbox acknowledgement or team mutation was performed. The browser/SQLite and pinned-source host fixtures do not prove a supported live host build or live provider behavior.

Owner acceptance should refresh the normal development plugin, open Roster for an existing verified team, and compare its blocked/running/completed Tasks with the exact native Run. Verify a real parent-generation change or host interruption yields stale/unverified observations and that merely opening the section does not consume mail. Preserve normal consent and host/schema refusal; do not reset data or manufacture a matching host contract to run the test.

Still open in #153: native inbox/delivery batches, decision-gate visibility/control policy, and other native dispatch/resource observations. Shared Mod/Codex store enrollment/migration remains separate under #149/#139/#141. This change does not close those issues or claim full Orca plugin convergence. The owner retains merging authority.
