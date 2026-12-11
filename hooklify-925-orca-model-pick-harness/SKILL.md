---
name: hooklify-925-orca-model-pick-harness
description: Set up and test a project- or bot-scoped Claude Code preflight for explicit model overrides on Orca orchestration worker starts.
---

# Orca worker model preflight

Use this skill in the initiating project or isolated bot workdir. Read [setup and platform evidence](references/setup.md) before enabling the hook. Copy the complete skill to that scope and append the supplied hook entry to its existing local Claude settings. Run the harmless fixture checks before activation.

## Coordinator workflow

1. Decide the destination agent, execution host, account/profile and worktree before resolving a model. A request without an explicit override proceeds without any catalog read.
2. Read the initiating session's effective model from current execution evidence. Skip catalog reads only when the requested ID and the full launch route are proven equal. A saved model pick, alias, default, or display label alone is insufficient.
3. For any other explicit override, use read-only `discover` for the resolved destination. Require one exact provider/model match and submit the exact listed ID on the first launch attempt. Stop if any route or catalog evidence is unavailable, stale, incomplete or ambiguous. Keep opaque IDs intact, including case, spaces and context suffixes.
4. The hook independently rechecks the route and exact ID in the submitted shell command. Its result is admission to the shell call. Orca's launch receipt and the model that the worker actually runs require separate observations.

The shipped destination adapter covers the local native Claude Chat route on the verified Windows Orca build. Other explicit destinations require their own verified source. The scoped Claude hook applies to direct shell-tool calls and uses the native command-hook contract. See [setup, syntax and boundaries](references/setup.md).
