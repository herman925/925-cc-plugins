# Orca bot team members

In **New team**, expand **Orca bot seats**, select **Find Orca bots** and choose a host, bot and conversation for each seat. **Roster → Edit roster** changes an existing seat. Refresh discovery after a rename or re-pair. The member keeps its seat ID when you change its binding. Each team's role revision and saved conversation belong to that team. A bot may participate in several teams. Bot settings, Soul, memory, schedules, connectors and skills stay under Orca's control.

## Open bot settings

In **Roster**, select **Open bot settings** on a bot's row to open that bot's page under **Orca Settings → Bots**. Navigation uses the saved bot ID, the host's installation ID, and the exact saved pairing for a remote bot. A renamed bot keeps its ID. A changed pairing, disconnected host, or changed workspace blocks navigation. A listening client opens its own bot settings on its computer.

The button only opens the Settings page. Settings changes are made in Orca. Navigation works independently of the selected conversation, including when the roster's saved chat has since closed.

The button is disabled on Orca 1.4.280 and 1.4.282. A compatible desktop must advertise `bots.openSettings` through `orca.host.has`. The proposed panel-only method takes `{ workspaceId, botId, installationId }` for a local bot and additionally `{ environmentId, pairingRevision }` for a paired bot. It uses the existing `workspace:read` grant and Orca’s trusted panel gesture guard. A successful call returns `{ opened: true }`. It requires a live paired host with native bot catalog support. The current published Orca API does not expose this method. [Wayfinder research resolution](https://github.com/herman925/925-cc-plugins/issues/212#issuecomment-7261045571) · [Orca 1.4.282 Host API](https://github.com/stablyai/orca/blob/v1.4.282/docs/reference/plugin-host-api.md)

A hidden Windows desktop built from the local Orca patch enrolled a real disposable local bot through the normal roster. A click on that seat opened the native Settings section for its saved bot ID and rendered the Soul and Memory controls. The roster browser fixture covers the older desktop state, same-name local and paired bots, rename, stale pairing and disconnection. The disposable Windows server exited before pairing, so the paired click still needs live verification.

## Starting work

On the public plugin host, save a roster with one or more bot seats. A bot Head opens its instructions after saving. An unprepared managed seat remains reserved for the native adapter, and a delegation to it shows a missing address. Place that brief and the team goal into the exact Head conversation named on screen. Its delegations carry the enrolled Lead and Worker instructions. You may also open an individual seat’s instructions. These are owner handoffs. The software cannot confirm that the owner pasted the brief. Readiness remains unknown. The manifest requires Orca 1.4.160 for the baseline workspace and storage calls. Stock bot enrollment additionally requires the public panel bridge, a focused workspace ID and the bot CLI. The stock plugin interface in Orca 1.4.280 exposes same-plugin worker calls, workspace identity and the CLI. It provides no operation to send owner input into or reveal an exact bot chat. Managed agent launches still require the existing native adapter. On macOS the panel tries the native adapter first, then falls back to the public host if available.

Where the installed compatibility adapter and native methods are available, **Prepare roster** submits role briefs to the saved sessions and records the submission before sending. Reopening a selected bot goes through its saved host and canonical chat. A lost acknowledgement is checked against the original operation ID. An uncertain submission remains visible and prevents rebinding until resolved. A paused bot, missing chat or changed installation blocks the operation.

Workers answer the original assignment using its native message ID. Leads assign work to direct reports and independently review each result. The Head collects its direct reports’ results and takes decisions to the owner in the Head chat. Every subject identifies the team, roster generation and seat. Use **Check mail** to inspect the current generation. The native proof path correlates the original assignment, result and supervisor review. Owner acceptance remains a separate action in the Head chat. The stock CLI exposes a bounded inbox view and cannot attest all three steps. An item number alone proves none of them.

## Paired routing

| Direction of a new question | Route from the sender’s host | Constraint |
| --- | --- | --- |
| Same host | `--to bot:<id> --chat <chatId>` | The selected chat must still exist. |
| Client to server | `--on <environmentId> --to bot:<id> --chat <chatId>` | Bind the server installation and local pairing revision. |
| Server to client | `--on-client <installationId> --to bot:<id>` | The client must listen and admit the ask. Orca chooses the chat. Non-Home pinned destinations cannot be guaranteed. |
| Reply to an existing question | `orchestration reply --id <originalId>` | Orca owns the return route. Admission, message storage and a completed result are separate states. |

A receiving client resolves a new question back to its enrolling server using its own environment list. It must find exactly one reachable installation ID and verify the selected bot and chat before using that environment’s ID. A reply to an existing question continues to use its original message ID.

For one-time admission, the owner can open the VPS bot chat on the Windows desktop and send a message with the Windows bot selected from the native @mention picker. Orca introduces that bot to that server chat and can show an approval card for its next ask. Adding the server under **Who can ask** permits agents across the server to ask that bot. [Native composer introduction](https://github.com/stablyai/orca/blob/16dc39cfb7ba5b16c88eef510a6141e223ece0be/src/renderer/src/components/bots/use-bot-chat-composer-room.tsx) · [Native admission decision](https://github.com/stablyai/orca/blob/16dc39cfb7ba5b16c88eef510a6141e223ece0be/src/main/runtime/orchestration/federation/paired-server-asks/paired-server-ask-import.ts)

A client-only advertisement supports mail. It exposes neither chat selection nor an owner-facing Head session. A new ask between two unrelated servers needs a verified route. Mixed teams also need a recorded native address for each managed agent. The panel cannot attest review by a managed agent across every pairing. Use the original thread and evidence when the panel reports an unverified outcome.

The pinned Orca 1.4.280 source defines the public panel request, desktop worker profile, original-message return path and the bot outcome used by the native adapter. [Public panel API](https://github.com/stablyai/orca/blob/16dc39cfb7ba5b16c88eef510a6141e223ece0be/src/shared/plugins/workers/plugin-host-api-panel-methods.ts) · [Worker profile](https://github.com/stablyai/orca/blob/16dc39cfb7ba5b16c88eef510a6141e223ece0be/src/main/plugins/workers/parent-process/plugin-worker-env.ts) · [Paired replies](https://github.com/stablyai/orca/blob/16dc39cfb7ba5b16c88eef510a6141e223ece0be/src/main/runtime/rpc/methods/orchestration/messaging/peer-mail-reply.ts) · [Bot request outcomes](https://github.com/stablyai/orca/blob/16dc39cfb7ba5b16c88eef510a6141e223ece0be/src/main/runtime/rpc/methods/bots-request-outcome.ts)

## Verification

| Coverage | Evidence |
| --- | --- |
| Local and server Worker, Lead and Head | Two Playwright scenarios use the real New team, Edit roster, preparation, reopen and Check mail operations with scripted native hosts and disposable bots. Each hierarchy contains both hosts, delegates two levels and produces independently linked direct-manager replies. |
| Public worker and CLI | A Playwright scenario exercises the public panel, registered handler, project store, discovery, owner handoff and reopen. With the owner-approved isolated dev plugin on Windows 1.4.280, Orca rendered the real panel. Its public handler discovered 3 local bots with 11 open chats and 1 paired-server bot with 1 chat. No listening-client advertisement was returned. |
| Live roster persistence | The Windows public panel handler saved and reopened six isolated teams with pinned local and paired Home chats. Edit roster moved the VPS bot from Lead to Worker. The role revisions advanced, the unchanged Head retained its revision, and the independent membership in another team remained intact. |
| Compatibility adapter | The pinned older host fixtures cover the existing native agent-team contract. The newer bot mail methods are feature-detected and exercised with host fixtures. Running those fixtures does not establish that any pinned older build implements the newer methods. |

Native mailbox inspection is bounded to the latest 100 entries per seat. The native adapter retains up to 100 dated observations per seat and configuration. If the host disconnects, Check mail labels the prior observations. Expired native evidence can leave a new or conflicting result unverified. Keep the original native request and result IDs in the task and the Head’s owner-facing summary.


### Live Windows and VPS role checks

The owner created one disposable bot per host. A QA worker used its own native identity to relay the role briefs returned by the public panel. Each bot answered in its selected Home chat. The stock host requires this handoff. The two bots represented distinct native actors.

| Seat | Observed behavior |
| --- | --- |
| Windows Head and VPS Worker | The Head sent assignment `msg_be1c69a8491e`. The Worker verified its pinned chat, then received a native decline for its separate supervisor-confirmation question. It returned the blocker on the original assignment as `msg_3fa3ba511d43`. Check mail linked the two IDs and left review unverified. The Head raised a decision in its QA Home. |
| VPS Head and Windows Worker | Initial discovery found the Windows client without the enrolled Worker among its advertised bots. The owner then selected the Windows bot from the native @mention picker in the pinned VPS Home and chose **Allow once** for the single arithmetic question. The two enrolled Home chats exchanged and reviewed that question as described below. |
| Windows Lead | The Lead verified its selected chat, its one VPS direct report, the pairing revision and the absence of a bound native manager session. It withheld delegation until it receives an authenticated parent assignment. |
| VPS Lead | The Lead verified its chat, its direct report and the missing manager address. The Windows Worker was absent from the advertised recipient list. |

The Windows Home received the question “What is 2 + 3?” as `msg_b438cb85e7f4`. The VPS Home received the Windows answer “2 + 3 = 5.” as `msg_286f960a172c`. Both the native thread ID and the answer payload referenced the original question. The VPS bot had recorded its expected answer of 5 before delivery and later confirmed in its pinned Home that the reply passed review.

The owner’s request used the native subject **QA arithmetic check**. The roster returned zero matching assignment rows for that team. The chat verifies the VPS bot’s arithmetic review. A protocol-linked direct-manager acceptance receipt, owner acceptance and a live three-actor Head → Lead → Worker round trip remain unverified. Isolated browser scenarios cover the three-role chain and exact-result reviews in both directions.

After verification, both disposable bots were removed through their native delete confirmations. Fresh inventories on Windows and the VPS contained neither bot. The run-owned homes were removed and their absence was checked separately on each host. Both QA terminals were closed and the isolated development plugin was unloaded.
