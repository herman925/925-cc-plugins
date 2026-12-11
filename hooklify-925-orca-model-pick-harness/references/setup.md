# Setup and validation

## Scope the hook

1. Choose the Orca project's root or the dedicated bot workdir that acts as its Claude Code project. Start the initiating conversation at this root so its actual worktree and hook `cwd` agree. Verify the supported route with `doctor` from a live local Orca native session in that root.
2. Copy the complete skill directory to `.claude/skills/hooklify-925-orca-model-pick-harness/` at that root. Use Node 22.15 or later with SQLite and Zstandard support visible on Claude Code's hook PATH.
3. Append [the supplied entry](../assets/pretooluse.json) to `hooks.PreToolUse` in this root's `.claude/settings.local.json`. Create that array if absent. Keep the existing entries, other events, settings and permission rules. If the entry is already present, avoid a duplicate. Review the diff and open a Claude session in this scope. Inspect `/hooks` for the registered `Bash|PowerShell` matcher and native command handler. Honor any project trust or managed policy required by Claude Code.
4. To remove the integration, remove that entry and the scope's skill copy. Keep other hooks and settings intact.

An existing Hookify plugin can continue evaluating its project rules. Hookify matches fields with declarative conditions and handles its own exceptions without denying the tool. The dynamic catalog check uses a separate native Claude Code `PreToolUse` command hook with `onFailure: "block"`. This requires native support for command `args` and blocking hook failures. The fixture exercised those settings on Claude Code 2.1.331. [Hookify rule engine](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/hookify/core/rule_engine.py), [Hookify hook executor](https://github.com/anthropics/claude-plugins-official/blob/main/plugins/hookify/hooks/pretooluse.py), [Claude Code hooks](https://code.claude.com/docs/en/hooks).

The hook covers literal `orca` or `orca.exe orchestration worker-start` commands sent through a scoped Claude shell tool. Use one command with separate flag values and quote each opaque model ID. Use `--spec-file` for complex task text. Shell interpolation, command chains, wrapper scripts, GUI launches, Codex tools and other launch entry points are outside the verified hook surface. A bot can use the hook when its initiating tool calls run in Claude Code with these scoped settings and a verified Orca session.

## Discover before dispatch

From the scoped root in the initiating session, use the copied helper:

```text
node .claude/skills/hooklify-925-orca-model-pick-harness/scripts/preflight.mjs doctor
node .claude/skills/hooklify-925-orca-model-pick-harness/scripts/preflight.mjs discover '<exact-listed-id>'
node .claude/skills/hooklify-925-orca-model-pick-harness/scripts/preflight.mjs discover '<model-id>' --provider '<configured-provider-prefix>'
```

Use the provider form only for a configured provider whose advertised IDs use the exact `provider--model` form. The coordinator compares both parts of catalog entries, including suffixes. For other IDs use the exact-ID form. Discovery returns a single ID and its evidence type on success. Exit 2 stops the attempt. Once discovery succeeds, pass its exact `id` as one quoted `--model` argument on the first invocation of `orca orchestration worker-start --environment local --worktree current --agent claude` with the authorized task arguments. Read [the Orca worker-start contract](https://orca.dev/docs/cli/orchestration).

The adapter reads existing catalog evidence. If the catalog is unavailable, stop the current attempt. A new discovery can use a complete listing refreshed through the same Orca launch picker for that destination. Neither the coordinator nor the hook uses a worker start as a probe.

## What the local adapter verifies

- **Destination.** The current local Windows native worktree and initiating structured Orca session must agree. The route is a new Claude Chat in that worktree. The adapter checks real host account selection with `orca account list --agent claude`, which is host-local and rejects `--environment`. The selected account must be System default or explicitly report `runsOnSystemDefault` with matching account identity. Separate managed profiles, overrides of the launching CLI/provider environment, alternate caller or retry routes, other worktrees, and remote, SSH or WSL placement are unverifiable with this adapter.
- **Initiating model.** For Claude, the shell hook reads the assistant transcript message for its exact `tool_use_id`, matched to the initiating Orca session's Claude handle. The coordinator reads the latest assistant model in its current open Claude turn. When that evidence is missing, including other initiating agents, treat effective-model equality as unproven and require the destination catalog. A same-route bypass also requires the actual launched account home and current destination profile to match.
- **Orca snapshot.** Use a local, saved-only `agentSession.modelCatalog` read for Claude and the exact worktree. On Orca 1.4.284, the coherent Claude projection carries `listingNamesConfiguredModel: true` for the exact, verified listing. Its `fetchedAt` must be within 15 minutes. Require one persisted row with the resolved system-account probe fingerprint, the same exact ID set and `complete: true`. A relist can advance the verified live clock while SQLite retains the unchanged facts. Recheck the route and live snapshot after reading Claude's picker. The adapter pins the Orca build because the projection and storage are versioned implementation details. [Saved-only catalog contract](https://github.com/stablyai/orca/blob/v1.4.284/src/shared/rpc-contract/structured-agent-session/structured-agent-session-params.ts), [coherent projection](https://github.com/stablyai/orca/blob/v1.4.284/src/main/native-chat/agent-model-catalog/agent-model-catalog-snapshot.ts), [scope fingerprint](https://github.com/stablyai/orca/blob/v1.4.284/src/main/native-chat/agent-model-catalog/agent-model-catalog-fingerprint.ts), [snapshot codec](https://github.com/stablyai/orca/blob/v1.4.284/src/main/native-chat/agent-model-catalog/agent-model-catalog-row-codec.ts).
- **System profile.** Ask the local Claude CLI for `list_models`, `get_settings`, and `initialize` using the system config home and destination workdir. These stream-JSON control requests carry no user prompt. The effective and system `modelPicker.options[].model` IDs must agree. The selectable picker set from Claude, with disabled entries excluded and exact advertised values retained, must equal the Orca snapshot and include the configured IDs. Raw account details, credential values, transcripts and catalog dumps stay local. [Orca's Claude control probe](https://github.com/stablyai/orca/blob/v1.4.284/src/main/claude/model-catalog/claude-model-catalog-probe.ts).

## Verification commands

Run these from the repository root. The first command uses policy and hook-payload fixtures. The second uses installed Claude Code in a disposable project with a loopback-only Messages fixture, a harmless help invocation and an echo command.

```text
node --test hooklify-925-orca-model-pick-harness/tests/preflight.test.mjs
node hooklify-925-orca-model-pick-harness/tests/claude-hook-runtime.mjs
```

The local `doctor` verified the actual account route, the current system picker and a uniquely matching complete Orca snapshot on Windows. Separate hook payloads allowed a listed ID and denied an absent ID using that local evidence. The runtime fixture verified that Claude Code consumes the scoped hook decision and still runs an unrelated command. The ID `ccs-claude-qcode-cc--deepseek-v4.1-flash[1m]` and rejection of `ccs-claude-qcode-cc--deepseek-v4.1-flash` are policy fixtures. Backend availability and an actual worker's effective model remain outside these checks.
