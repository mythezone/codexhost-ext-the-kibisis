# The Kibisis · 神囊

[简体中文](README.zh-CN.md) · [Download the extension ZIP](https://github.com/mythezone/codexhost-ext-the-kibisis/releases/latest/download/the-folio.zip)

Save the parts of a CodexHost conversation you want to act on or revisit. A to-do can hold a shell command for the next time you log into a server. A bookmark keeps a useful answer with your own notes. Longer replies go on a reading list, and files can be saved as snapshots alongside their source threads. Codex Desktop, CodexHost Web and mobile clients connected to the same Host share one library.

The name comes from the *kibisis* (κίβισις), the pouch the nymphs gave Perseus in Greek mythology. Like its companion extensions The Althing and The Museion, it takes its name from a place or object in the ancient world. [Apollodorus, *Library* 2.4.2, Perseus Digital Library](https://beta.perseus.tufts.edu/urn:cts:greekLit:tlg0548.tlg001.perseus-eng2/section:2.4.2/)

## Install

1. Download the release asset **the-folio.zip**. In CodexHost Web open **Plugins → Import plugin**, or open **Settings → Plugins** in Codex Desktop. Import the ZIP and enable **The Kibisis**. [Latest release](https://github.com/mythezone/codexhost-ext-the-kibisis/releases/latest)
2. Select **The Kibisis** in the Web plugin workspace or the Desktop sidebar. On reMU / iCodexHost, connect to the same Host node and open the library. App versions that show **The Folio · 典册** on the Market screen use that entry with the new Host release.
3. If you already use **The Folio**, update that installation. The Host finds your existing items and file snapshots under the extension ID `the-folio`. The release filename and the `folio/*` RPC names use that same identity.

## Use the library

| Light | Dark |
| --- | --- |
| ![The Kibisis management page in light mode](assets/screenshots/kibisis-light.webp) | ![The Kibisis management page in dark mode](assets/screenshots/kibisis-dark.webp) |

| Collection | What you can do |
| --- | --- |
| To-dos | Save a task with a command, personal note and priority. Shell snippets stay as text for you to run manually. Mark a task done when you finish it. |
| Notes | Bookmark a selection or a complete reply, add tags and pin it. Use **Open conversation** to return to the source thread. |
| Read later | Keep a long answer in full and move it from unread to reading or archived. |
| Files | Upload a file or capture a file on the Host. Download the saved bytes even after the original moves. A path-only reference reads the current file. |

In **Web chat**, select a passage or click a reply or code block. Expand the **Save to** control in the conversation, check its preview, then choose **To-do**, **Bookmark** or **Read later**. A recognized shell block saved as a to-do also populates the command field.

On the management page, filter by text, tag or status. Select individual rows or whole pages in the current collection and download Markdown or JSON. The statistics panel shows work by status, file sizes, recent activity and counts per workspace.

## Host RPC for mobile and other clients

The extension advertises `manifestVersion: 2` and protocol version `1`. Extension frontends call `api.backend.invoke(method, params)` and receive the method's return value directly. Other clients call `codexhost/extensions/backend/invoke` on the authenticated Host. For example, POST this body to the Web gateway's `/api/ch/v1/rpc` using your Host session cookie or authorized bearer token.

```json
{
  "method": "codexhost/extensions/backend/invoke",
  "params": {
    "id": "the-folio",
    "method": "folio/items/create",
    "params": {
      "kind": "todo",
      "title": "Check disk space at the next maintenance window",
      "command": "df -h /srv",
      "tags": ["maintenance"],
      "source": { "threadId": "replace-with-thread-id", "cwd": "/srv/project" }
    }
  }
}
```

For this HTTP example, check `body.error` first, then read the ID at `body.result.result.item.id`. The outer `result` belongs to the gateway and the inner `result` to the Host's extension invocation. Omit optional parameters you do not have.

| Method | Input and result |
| --- | --- |
| `folio/health` | `{}` → `{ok, extensionId, version, protocolVersion, dataDir, itemCount}`. |
| `folio/items/list` | Filter by `kind, status, query, tag, workspaceId, threadId` with `limit, offset`. Returns `{items, total, hasMore}`, pinned first, then newest update first. |
| `folio/items/get` | `{id}` → `{item}`. |
| `folio/items/create` | Supply `kind, title` plus optional content, command, note, tags, priority, status, pinned flag, source or file input. Returns `{item}`. |
| `folio/items/update` | Supply `id` and any edited fields among `kind, title, content, command, note, tags, priority, status, pinned`. Returns `{item}`. Changing status to `done` sets `completedAt`. Reopening clears it. |
| `folio/items/delete` | `{id}` or `{ids}` → `{deletedIds}`. Deleting the last reference releases the stored blob. |
| `folio/files/read` | `{id}` or `{path, cwd?}` → `{id?, fileName, mimeType, byteSize, sha256, contentBase64}`. |
| `folio/stats` | Optional `workspaceId`. Returns `total, byKind, openTodos, completedTodos, unreadReadLater, readingReadLater, totalFileBytes, byWorkspace, recentActivityCount7d`. |
| `folio/export` | Set `format` to `markdown` or `json`. Optional `ids, kind, status` are intersected. Returns `{format, fileName, mimeType, content, itemCount, generatedAt}`. |

Kinds are `todo`, `bookmark`, `read_later` and `file`. Items start as `open`, except `read_later` items start as `unread`. Timestamps are UTC ISO-8601 strings. The default list limit is 100. Request a positive `limit` and advance `offset` by the returned `items.length` while `hasMore` is true. A page of long items can reach the transport limit before the requested row count. [Item, source and file types](src/types.ts)

### File storage and limits

For `folio/items/create` with `kind: "file"`, send either standard padded `fileContentBase64` or `captureWorkspaceFile: true` with `source.filePath`. For example, `{ "cwd": "/srv/project", "filePath": "reports/weekly.md" }` in `source` captures that file on the Host. Relative paths require an absolute workspace directory. The backend rejects parent traversal, symlinks escaping that directory and non-regular files. An absolute path without a workspace directory uses the file's real parent as its boundary. Trusted clients with RPC access can name files readable by the Host's system account.

A Host-side snapshot can contain up to **50 MiB**. The reference Host limits each backend IPC message to **2 MiB** of JSON, so a single base64 upload or download carries slightly under **1.5 MiB** of raw data. Larger snapshots can be created by path on the Host. File bytes are retrieved via `folio/files/read`. Large text exports can be split into smaller selections.

The single backend stores its index and content-addressed snapshots in `$CODEXHOST_DATA_DIR/host-extension-data/the-folio/`. Disable the extension before backing up or restoring the directory, including both `items.json` and `blobs/`. If `items.json` is missing while snapshots remain, startup stops and preserves the snapshots. Keep a copy of the directory and restore the matching index from backup before re-enabling the extension.

## Build and verify

Use Node.js 22.19+ within the 22.x series or Node.js 24.x, npm, and the `zip` and `unzip` command-line tools.

```sh
npm ci
npm test
npm run pack
```

`npm test` type-checks, builds, packages and runs tests against the built entries. The installable files are written to `dist/` and the ZIP to `dist-release/the-folio.zip`. For an integration check with two clients and an isolated Host data directory, use Node.js 24 to run `node scripts/verify-host.mjs /path/to/built/codex-host`.

Version 0.2.0 passed all 23 tests and a real Host upgrade from 0.1.0. Two clients could still read the original to-do, completion status and file snapshot after the upgrade.
