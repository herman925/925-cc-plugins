# Webpage Review write actions

Use the project bearer token and request handling in [access and formats](access.md). Verify its project and current role with `GET /api/session` before writing. Use the saved `isAdmin` as a hint and the verified `session.role` for authority. If the token lacks the required role, explain what token is needed.

## Identify the target

- For a new thread, verify the exact page URL against the project's whitelist. Use a page anchor for page-wide feedback. For feedback pinned to an element or a request to re-pin, identify the exact element on the current page and obtain fresh `signals` and `algoVersion` from the Webpage Review extension or a compatible client. Use the current project's supported algorithm versions from the session response. Ask for the anchor capture if you cannot get it. A selector by itself is insufficient.
- For an existing thread, read the selected project's threads and match the user's reference to the returned `thread.id`. Verify the project's ID and the page URL. Ask if the reference or target conflicts with the evidence. For deletion, make sure the user explicitly requested deletion of the identified thread. Verify the target before uploading an attachment to an existing comment as well.

## Send the request

### Run write commands

Use the bundled [API client](../scripts/webpage_review.py) with the verified project root. Put text in a UTF-8 file and use API IDs from the project's thread list or the API response to a completed write.

```bash
client=/path/to/webpage-reviewer/scripts/webpage_review.py
python3 "$client" --project-root /path/to/project reply THREAD_ID --body-file reply.txt
python3 "$client" --project-root /path/to/project attach COMMENT_ID screenshot.png
python3 "$client" --project-root /path/to/project resolve THREAD_ID
```

The client also accepts `create PAGE_URL --body-file comment.txt`, `repin THREAD_ID anchor.json`, `reopen THREAD_ID`, and `delete THREAD_ID`. An anchor JSON file contains `signals` and `algoVersion`. Pass it with `--anchor-file` to create an element thread. Use `--file-count` in place of `--body-file` for a file-only comment, then call `attach` with its returned comment ID.

### API reference

Prefix all routes below with `https://public-tools.hjc925.cloud/webpage-review`. Use `Content-Type: application/json` for JSON bodies. Let the service assign author and role from the token.

| Action | Required role | Route and body | Verify success |
| --- | --- | --- | --- |
| Create a thread | Reviewer or admin | `POST /api/threads` with `{"url":"https://example.com/page","anchorType":"page","body":"Comment text"}`. For an element, use `anchorType: "element"` and include `signals` and `algoVersion`. | `201` with the new `thread` and `comment`. |
| Reply | Reviewer or admin | `POST /api/threads/{threadId}/comments` with `{"body":"Reply text"}`. | `201` with a `comment` on the selected thread. |
| Attach a file | Reviewer or admin | `POST /api/comments/{commentId}/uploads?name=<encoded-filename>` with raw file bytes. Use the returned or verified comment ID, the percent-encoded basename, and one request per requested file. | `201` with the new `upload` linked to that comment. |
| Re-pin | Reviewer or admin | `POST /api/threads/{threadId}/repin` with fresh `signals` and their `algoVersion`. | `200` with the selected thread, new anchor signals, and `orphaned: false`. |
| Resolve | Admin | `POST /api/threads/{threadId}/resolve` with no body. | `200` with the selected thread in status `resolved`. |
| Reopen | Admin | `POST /api/threads/{threadId}/reopen` with no body. | `200` with the selected thread in status `open`. |
| Delete | Admin | `DELETE /api/threads/{threadId}` with no body. This hides the thread from review lists. The API offers no undo. | `200` with the deleted thread and `deletedAt`. |

For a new comment with attachments, check the project's upload limits in the session response. Send the text first, then attach the files against its returned `comment.id`. For a file-only comment, send the planned number as `fileCount` when creating the thread or reply. On a partial failure, report the posted comment and each successful attachment, then continue only with the remaining files if the user authorized them.

Keep requests sequential when one depends on another. After a timeout or ambiguous response, read the target again and reconcile the outcome before retrying. If you cannot tell whether a write landed, report that uncertainty and stop. Summarize the confirmed changes using thread references or IDs.

[Webpage Review API guide](https://docs.hjc925.cloud/public-tools/webpage-review-api/)
