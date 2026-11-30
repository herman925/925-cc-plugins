# Webpage Review access and formats

Sources: [Webpage Review guide](https://docs.hjc925.cloud/public-tools/webpage-review/) and [API guide](https://docs.hjc925.cloud/public-tools/webpage-review-api/). Check these guides if the service differs from this reference.

## Read routes

Prefix every route with `https://public-tools.hjc925.cloud/webpage-review`. Keep `/webpage-review` in the URL. Each `{id}` matches `[A-Za-z0-9_-]{1,64}`. Use IDs returned by the service or present in authorized evidence. A project ID, a thread ID, a ticket reference, and an upload ID are not interchangeable.

| Access | Documented GET | Use |
| --- | --- | --- |
| Reviewer | `/api/session` or `/api/auth` | Read `project.id`, `project.name`, `session.role`, and `sites`. Use this response for identity and site choices. Do not open its sites until the project is selected. |
| Reviewer | `/api/sites` | Read the selected project's whitelist if needed. |
| Reviewer | `/api/threads` | Read threads in the token's project, with their replies and available context. This route does not select a project by name or ID. |
| Reviewer | `/api/uploads/{id}` | Fetch a file using an upload ID tied to a comment in the selected project. |
| Admin | `/admin/api/projects` | List projects for selection. Use only the metadata necessary to identify them. |
| Admin | `/admin/api/projects/{id}/whitelist` | Read the selected project's allowed addresses. |
| Admin | `/admin/api/projects/{id}/threads` | Read threads for the selected project. Do not use the all-project thread list. |
| Admin | `/admin/api/uploads/{id}` | Fetch a file linked to a comment in the selected project. Do not guess upload IDs. |

Reviewer requests use `Authorization: Bearer <token>`. Verify the returned `project.id` before reading any threads or uploads. If it does not match the selection, stop. `401` means missing or unknown token; `403` means insufficient permission; `410` means revoked or expired. Ask for the applicable local access or an export, not for the token value. Do not retry without a change in access.

For local HTTP reads, use a secret-aware client. For example, with curl 8.3 or later, this reads the session with a token already provisioned in the local `WEBPAGE_REVIEW_TOKEN` environment variable (an example name, not a service requirement). Save the response outside the repository and extract only the project and site fields you need. Do not enable tracing or follow redirects with the credential.

```sh
curl -q --fail --silent --show-error --proto '=https' --max-time 20 \
  --variable '%WEBPAGE_REVIEW_TOKEN' \
  --expand-header 'Authorization: Bearer {{WEBPAGE_REVIEW_TOKEN}}' \
  --output "$SESSION_OUTPUT" --write-out '%{http_code}\n' \
  'https://public-tools.hjc925.cloud/webpage-review/api/session'
```

Set `SESSION_OUTPUT` to a file in a private temporary directory. Require HTTP `200` and the documented session JSON. Do not print the full response. For a reviewer attachment, use the same options with `/api/uploads/{id}` and a separate output file. Require HTTP `200` and check the file as described below.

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
2. **Thread data.** The API guide shows a session JSON example. It lists the thread and upload routes but does not specify the thread response fields or query parameters. Inspect the returned JSON structure without printing private fields such as `boxPath`. Use the actual page, comment, reply, anchor, and attachment fields present. Do not invent `page`, `version`, or `projectId` query parameters. Check coverage rather than assuming a partial response contains all threads.
3. **Uploaded image.** Retrieve each relevant file with the applicable documented GET or from its ticket folder in a supplied ZIP. Inspect the response and validate that the bytes are a supported image before opening. Treat a login page, error response, or missing file as a gap. Open the bytes in an image reader or in an authorized browser image preview that returns a visual result. Do not infer the content from the extension or MIME type alone. Do not forward review credentials to a live site, redirect destination, or third-party viewer.
4. **Exports.** Markdown and JSON are generated by the browser. They contain attachment references, not bytes. A URL in a manifest does not grant access; use only a documented, authorized fetch route. A ZIP has `review.md`, `review.json`, and the files grouped by ticket reference. Check `MISSING.txt` for unavailable bytes. Read or extract only needed entries to a private temporary location. Reject paths that escape that location. Never fetch a local `boxPath`. Prefer an existing ZIP supplied by the user over initiating a new server export.
