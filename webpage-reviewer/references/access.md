# Webpage Review access and formats

Sources: [Webpage Review guide](https://docs.hjc925.cloud/public-tools/webpage-review/) and [API guide](https://docs.hjc925.cloud/public-tools/webpage-review-api/). Check these guides if the service differs from this reference.

## Set up a project token file

An authorized admin opens the [Webpage Review admin panel](https://public-tools.hjc925.cloud/webpage-review/admin), selects the project, and mints a token for that project. Use the `reviewer` role for reads and ordinary review writes. Resolving, reopening, and deleting threads require the `admin` role. A project ZIP export is an alternative for reads that includes attachment bytes when available.

Use `<project root>/.secrets/webpage-review-token.json`. If the user keeps multiple Webpage Review projects in one local folder, use `.secrets/webpage-review-token.<project-id>.json` when the selected project's verified ID is known. Use only the active project's file. Each file contains one token with these fields:

```json
{
  "projectName": "Example project",
  "projectId": "example-project-id",
  "token": "<entered locally>",
  "isAdmin": false
}
```

### Find and verify a saved file first

Run `session` on the execution host with the selected project root and ID. The client checks the ID-specific file before the generic file in that root. When the user identifies an additional checkout of the same project, pass `--checkout /path/to/checkout` with `--project-id`. The client checks that location after the primary root and requires a shared Git common directory or the same configured `origin`. It verifies the preferred file in each location with `/api/session` until it finds suitable access. It reports invalid files and leaves them in place. It checks only the specified locations on the machine running the client.

### Open the private desktop form

When `session` finds no file and the selected API project ID is known, the skill can invoke the helper from the corresponding local Orca workspace. The command starts the form and carries only the project and path. Enter the token in the masked desktop dialog.

```bash
python /path/to/webpage-reviewer/scripts/webpage_review.py --project-root /path/to/project --project-id example-project-id setup
```

The helper repeats discovery before it opens the form. It checks that Orca and the helper share the active Windows desktop and that the current Orca workspace runs locally. The form shows the project ID and exact save path. Cancel closes the form without sending a request or writing a file. On submit, the same process verifies the project and role with `/api/session` and reports only whether the token was saved. The form sends the token directly to the helper in memory. Keep credential entry out of chat, terminal prompts, browser automation, and command arguments.

Private setup requires a Git-ignored `.secrets/` directory and an untracked target. With the selected ID, the new file is `.secrets/webpage-review-token.<project-id>.json`. On Windows the helper restricts file access to the executing user before writing the credential. The existing JSON shape is preserved, with `projectName` and `projectId` from the verified session and `isAdmin` set from the verified role. Use `setup --require-admin` when the requested operation requires admin access. Use `setup --replace` only after the user asks to replace the existing selected file. The form shows that file's location before submitting.

### Orca host support

The separate desktop form is supported on a verified local Windows Orca desktop with Python Tk. File discovery and API operations also work on the executing host when a token file is already available. Orca's structured question replies send answers to the agent provider and can record them in the journal, including when submitted from mobile. Orca's masked Composio key form is wired to the dedicated Composio credential handler. Plugin secrets use plugin-owned storage and require an approved plugin. [Codex replies](https://github.com/stablyai/orca/blob/v1.4.284/src/main/codex/structured/prompts/codex-structured-prompt-replies.ts#L112-L145), [journal schema](https://github.com/stablyai/orca/blob/v1.4.284/src/shared/agent-session/journal/agent-session-journal-types.ts#L123-L137), [mobile replies](https://github.com/stablyai/orca/blob/v1.4.284/mobile/src/session/native-chat/input/prompts/use-mobile-structured-prompt-responses.ts#L61-L147), [Composio handler](https://github.com/stablyai/orca/blob/v1.4.284/src/main/runtime/rpc/methods/bots-composio.ts#L160-L174), [plugin host API](https://github.com/stablyai/orca/blob/v1.4.284/docs/reference/plugin-host-api.md).

The desktop checks were verified on Orca 1.4.284. The paired 1.4.282 VPS reports a headless runtime. The browser CLI can request a shared desktop tab or an unseen headless tab. A private callback addressed to the requesting user and scoped to the paired execution host was unavailable through the verified skill interfaces. For a paired VPS, mobile-only session, or other unsupported host, use an existing file on the execution host or an authorized project export for reads. [Orca browser tab routing](https://github.com/stablyai/orca/blob/v1.4.284/src/cli/browser/browser-tab.ts#L85-L109).

## Read routes

### Run the API client

Use Python 3.9 or newer to run the bundled [API client](../scripts/webpage_review.py). The default root is the current Git checkout root, or the current directory outside Git. Pass `--project-root` for a specific project folder. Use `--project-id` when selecting a project-specific filename or checking against a known project ID. The client reads the project token file directly and verifies its project and role before calling a read or write route. In a Git checkout, it requires the exact token file to be untracked and Git-ignored.

```bash
client=/path/to/webpage-reviewer/scripts/webpage_review.py
python3 "$client" --project-root /path/to/project session
python3 "$client" --project-root /path/to/project threads --url 'https://example.com/page'
python3 "$client" --project-root /path/to/project download UPLOAD_ID ./attachment.png
```

Use `threads` without `--url` for the entire project. Match human-readable thread references against the returned rows before using their API IDs in write commands. Run `--help` or see [write examples](write-actions.md#run-write-commands) for mutations.

### API reference

Prefix every route with `https://public-tools.hjc925.cloud/webpage-review`. Keep `/webpage-review` in the URL. Each `{id}` matches `[A-Za-z0-9_-]{1,64}`. Use IDs returned by the service or present in authorized evidence. A project ID, a thread ID, a ticket reference, and an upload ID are not interchangeable.

| Access | Documented GET | Use |
| --- | --- | --- |
| Reviewer | `/api/session` or `/api/auth` | Read `project.id`, `project.name`, `session.role`, and `sites`. Use this response for identity and site choices. Do not open its sites until the project is selected. |
| Reviewer | `/api/sites` | Read the selected project's whitelist if needed. |
| Reviewer | `/api/threads?scope=all` | Read all threads in the token's verified project, with their replies and available context. |
| Reviewer | `/api/threads?url=<encoded-page-url>` | Read threads for one verified page. URL-encode the full page URL as the `url` value. |
| Reviewer | `/api/uploads/{id}` | Fetch a file using an upload ID tied to a comment in the selected project. |
| Admin | `/admin/api/projects` | List projects for selection. Use only the metadata necessary to identify them. |
| Admin | `/admin/api/projects/{id}/whitelist` | Read the selected project's allowed addresses. |
| Admin | `/admin/api/projects/{id}/threads` | Read threads for the selected project. Do not use the all-project thread list. |
| Admin | `/admin/api/uploads/{id}` | Fetch a file linked to a comment in the selected project. Do not guess upload IDs. |

Token requests use `Authorization: Bearer <token>`. Parse the token file inside the same local process that sends the HTTP request. Pass the token to the HTTP client in memory and capture only the response data needed for the task. Disable redirects and request tracing. Require HTTP `200` and the documented session JSON. Verify the returned `project.id` against both the file and the project the user selected before reading or changing review data. Use the verified `session.role` and report any mismatch with the saved `isAdmin` value. A bearer token with role `admin` still belongs to one project and uses the `/api` routes. For authorized changes, use the [project-token write routes](write-actions.md). The `/admin/api` reads require the gateway session described below.

`401` means a missing or unknown token, `403` means insufficient permission, and `410` means revoked or expired. Report the reason and wait for the user's replacement choice or an authorized project export before retrying. When a download is needed, require HTTP `200`, save it in a private temporary location, and inspect it as described below.

The admin panel is `/admin`. Admin GETs use the signed-in browser's gateway session cookie and account flag, never a reviewer bearer token. Run the request in an authorized tab already on the service origin, or use the documented install page on that origin as the tab. Do not load an admin view that automatically reads threads or changes read state. Use only paths from the table. For example, inside the browser:

```js
async function readReview(route) {
  const base = 'https://public-tools.hjc925.cloud/webpage-review';
  const response = await fetch(base + route, {
    method: 'GET', mode: 'same-origin', credentials: 'same-origin', redirect: 'error'
  });
  if (response.status !== 200) throw new Error(`Webpage Review: HTTP ${response.status}`);
  return response;
}
```

Use `response.json()` for project, whitelist, and thread reads. Return only the fields needed for the review. For uploads, use `response.blob()` or save the response bytes through the local browser tool. Open a successfully decoded raster image in a local image reader or as a browser image preview, then inspect it visually. Do not navigate to an unvalidated file or render it as HTML. Do not extract the cookie or print the blob as text. If the browser cannot expose the bytes or a visual result, request an existing scoped ZIP.

## Interpret pages, threads and files

1. **Page and anchor.** Use the actual live site for rendered content. A thread belongs to one page. Its anchor identifies a position by an element fingerprint, which can lose its match after the page changes or when elements look alike. Inspect the matching location only when supported by the recorded context and current page. The guides specify no stored page snapshot, version selector, or separate annotation-image API. If a view or artifact displays an annotation image, identify its source separately from both a new screenshot and a comment upload.
2. **Session and thread data.** The guide shows session `sites` as URLs. The live API also returns whitelist objects with `origin`, `pathPrefix`, `wholeOrigin`, and `includeSubdomains`. Apply those scope fields when present. The live thread route requires either `url` or `scope=all`; omitting both returns HTTP `400`. The live response has a `threads` array with `comments` per thread and `uploads` per comment. Inspect the returned JSON structure and verify scope without printing private fields such as `boxPath`. Check coverage and use the page, comment, anchor, and attachment fields actually returned.
3. **Uploaded image.** Retrieve each relevant file with the applicable documented GET or from its ticket folder in a supplied ZIP. Inspect the response and validate that the bytes are a supported image before opening. Treat a login page, error response, or missing file as a gap. Open the bytes in an image reader or in an authorized browser image preview that returns a visual result. Do not infer the content from the extension or MIME type alone. Do not forward review credentials to a live site, redirect destination, or third-party viewer.
4. **Exports.** Markdown and JSON are generated by the browser. They contain attachment references, not bytes. A URL in a manifest does not grant access; use only a documented, authorized fetch route. A ZIP has `review.md`, `review.json`, and the files grouped by ticket reference. Check `MISSING.txt` for unavailable bytes. Read or extract only needed entries to a private temporary location. Reject paths that escape that location. Never fetch a local `boxPath`. Prefer an existing ZIP supplied by the user over initiating a new server export.
