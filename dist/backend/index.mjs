// src/backend/index.ts
import { randomUUID as randomUUID2 } from "node:crypto";
import { constants as constants2 } from "node:fs";
import { mkdir as mkdir2, open as open2, readdir as readdir2, rename as rename2, rm as rm2 } from "node:fs/promises";
import { join } from "node:path";

// src/backend/export.ts
var headings = {
  todo: "Todos / 待办",
  bookmark: "Bookmarks / 收藏笔记",
  read_later: "Read later / 待阅",
  file: "Files / 文件库"
};
function fencedCommand(command) {
  const longest = command.match(/`+/g)?.reduce((n, run) => Math.max(n, run.length), 0) ?? 0;
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [fence + "sh", command, fence].join("\n");
}
function markdown(items, generatedAt) {
  const lines = ["# The Kibisis · 神囊", "", `Generated: ${generatedAt} · Items: ${items.length}`];
  for (const [kind, heading] of Object.entries(headings)) {
    const group = items.filter((item) => item.kind === kind);
    if (!group.length) continue;
    lines.push("", "## " + heading);
    for (const item of group) {
      lines.push(
        "",
        "### " + item.title.replace(/[\r\n]+/g, " "),
        "",
        "- ID: " + item.id,
        "- Status: " + item.status,
        "- Priority: " + item.priority,
        "- Created: " + item.createdAt,
        "- Updated: " + item.updatedAt
      );
      if (item.completedAt) lines.push("- Completed: " + item.completedAt);
      if (item.pinned) lines.push("- Pinned: true");
      if (item.tags.length) lines.push("- Tags: " + item.tags.join(", "));
      if (item.content) lines.push("", item.content);
      if (item.command) lines.push("", "#### Command / 命令", "", fencedCommand(item.command));
      if (item.note) lines.push("", "#### Note / 批注", "", item.note);
      if (item.source) {
        lines.push("", "#### Source / 对话溯源", "");
        for (const [key, value] of Object.entries(item.source)) lines.push(`- ${key}: ${value}`);
      }
      if (item.fileMeta) {
        lines.push("", "#### File / 文件", "");
        for (const [key, value] of Object.entries(item.fileMeta)) lines.push(`- ${key}: ${value}`);
      }
    }
  }
  return lines.join("\n") + "\n";
}
function exportItems(items, format) {
  const generatedAt = (/* @__PURE__ */ new Date()).toISOString();
  const metadata = { extensionId: "the-folio", protocolVersion: 1, exportedAt: generatedAt, itemCount: items.length };
  const json = format === "json";
  return {
    format,
    generatedAt,
    itemCount: items.length,
    fileName: `the-folio-${generatedAt.replace(/[:.]/g, "-")}.${json ? "json" : "md"}`,
    mimeType: json ? "application/json" : "text/markdown",
    content: json ? JSON.stringify({ ...metadata, items }, null, 2) : markdown(items, generatedAt)
  };
}

// src/backend/files.ts
import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
var MAX_BYTES = 50 * 1024 * 1024;
var SHA256_HEX = /^[a-f0-9]{64}$/;
var MIME = {
  ".txt": "text/plain",
  ".md": "text/markdown",
  ".csv": "text/csv",
  ".pdf": "application/pdf",
  ".json": "application/json",
  ".zip": "application/zip",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp"
};
function stringValue(value, field) {
  if (value === void 0) return void 0;
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new TypeError(`Invalid ${field}`);
  }
  return value;
}
function downloadName(name) {
  const base = path.posix.basename(name.replaceAll("\\", "/")).replace(/[\x00-\x1f\x7f]/g, "").trim();
  return !base || base === "." || base === ".." ? "file" : base;
}
function mimeFor(name) {
  return MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}
function digest(bytes) {
  return createHash("sha256").update(bytes).digest("hex");
}
function within(root, file) {
  const relative = path.relative(root, file);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Path escapes workspace directory");
  }
}
async function readLocal(file, cwd) {
  if (!file || file.includes("\0") || [file, cwd ?? ""].some((p) => p.split(/[\\/]/).includes(".."))) {
    throw new Error("Invalid file path");
  }
  if (cwd !== void 0 && !path.isAbsolute(cwd) || !cwd && !path.isAbsolute(file)) {
    throw new Error("Relative file paths require an absolute cwd");
  }
  const root = await realpath(cwd ?? path.dirname(file));
  const target = path.resolve(cwd ?? root, file);
  const canonical = await realpath(target);
  within(root, canonical);
  if (!(await stat(canonical)).isFile()) throw new Error("Expected a regular file");
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Expected a regular file");
    if (info.size > MAX_BYTES) throw new RangeError("File exceeds 50 MiB");
    const checked = await realpath(target);
    within(root, checked);
    const current = await stat(checked);
    if (checked !== canonical || info.ino !== current.ino || info.dev !== current.dev) {
      throw new Error("File path changed during read");
    }
    const buffer = Buffer.allocUnsafe(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error("File size changed during read");
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}
async function blobDirectory(dataDir) {
  const dir = path.join(dataDir, "blobs");
  await mkdir(dir, { recursive: true, mode: 448 });
  if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid blob directory");
  return dir;
}
function decodeBase64(value) {
  if (typeof value !== "string") throw new TypeError("Expected fileContentBase64 string");
  if (value.length > 4 * Math.ceil(MAX_BYTES / 3)) throw new RangeError("File exceeds 50 MiB");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > MAX_BYTES) throw new RangeError("File exceeds 50 MiB");
  if (bytes.toString("base64") !== value) throw new Error("Invalid base64 content");
  return bytes;
}
async function saveSnapshot(dataDir, bytes) {
  const id = digest(bytes);
  const dir = await blobDirectory(dataDir);
  const temp = path.join(dir, `.folio-${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 384);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path.join(dir, id));
    if (process.platform !== "win32") {
      const directory = await open(dir, "r");
      try {
        await directory.sync();
      } finally {
        await directory.close();
      }
    }
  } finally {
    await rm(temp, { force: true });
  }
  return id;
}
async function prepareFile(dataDir, title, source, params) {
  if (params.fileMeta !== void 0 && (params.fileMeta === null || typeof params.fileMeta !== "object" || Array.isArray(params.fileMeta))) {
    throw new TypeError("Invalid fileMeta");
  }
  const input = params.fileMeta ?? {};
  const absolutePath = stringValue(input.absolutePath, "absolutePath");
  const relativePath = stringValue(input.relativePath, "relativePath");
  const name = downloadName(stringValue(input.fileName, "fileName") ?? source?.filePath ?? absolutePath ?? relativePath ?? title);
  const mimeType = stringValue(input.mimeType, "mimeType") ?? mimeFor(name);
  const size = input.byteSize ?? 0;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new TypeError("Invalid byteSize");
  const claimedHash = stringValue(input.sha256, "sha256")?.toLowerCase();
  if (claimedHash && !SHA256_HEX.test(claimedHash)) throw new TypeError("Invalid sha256");
  if (params.captureWorkspaceFile !== void 0 && typeof params.captureWorkspaceFile !== "boolean") {
    throw new TypeError("Invalid captureWorkspaceFile");
  }
  const meta = {
    fileName: name,
    mimeType,
    byteSize: size,
    hasLocalSnapshot: false,
    ...relativePath && { relativePath },
    ...absolutePath && { absolutePath },
    ...claimedHash && { sha256: claimedHash }
  };
  let bytes;
  if (params.fileContentBase64 !== void 0) {
    bytes = decodeBase64(params.fileContentBase64);
  } else if (params.captureWorkspaceFile === true) {
    if (!source?.filePath) throw new Error("Workspace capture requires source.filePath");
    bytes = await readLocal(source.filePath, source.cwd);
  } else {
    return meta;
  }
  const id = await saveSnapshot(dataDir, bytes);
  return { ...meta, byteSize: bytes.length, sha256: id, vaultBlobId: id, hasLocalSnapshot: true };
}
async function readFileRpc(dataDir, item, params) {
  if (item && item.kind !== "file" && !item.fileMeta) throw new Error("Expected an item with a file");
  const meta = item?.fileMeta;
  const file = item ? meta?.absolutePath ?? item.source?.filePath : stringValue(params.path, "path");
  let bytes;
  let sha256;
  if (meta?.hasLocalSnapshot) {
    const id = meta.vaultBlobId;
    if (!id || !SHA256_HEX.test(id)) throw new Error("Invalid snapshot identifier");
    const dir = await blobDirectory(dataDir);
    const blob = path.join(dir, id);
    try {
      if (!(await lstat(blob)).isFile()) throw new Error("Invalid snapshot file");
      bytes = await readLocal(blob, dir);
      sha256 = digest(bytes);
      if (sha256 !== id) throw new Error("Snapshot integrity check failed");
    } catch (error) {
      if (error.code !== "ENOENT" || !file) throw error;
    }
  }
  if (!bytes) {
    if (!file) throw new Error("No file path or snapshot available");
    bytes = await readLocal(file, item ? item.source?.cwd : stringValue(params.cwd, "cwd"));
  }
  const fileName = downloadName(meta?.fileName ?? file ?? "file");
  return {
    ...item && { id: item.id },
    fileName,
    mimeType: meta?.mimeType ?? mimeFor(fileName),
    byteSize: bytes.length,
    sha256: sha256 ?? digest(bytes),
    contentBase64: bytes.toString("base64")
  };
}
async function collectBlobs(dataDir, remaining) {
  const dir = await blobDirectory(dataDir);
  const entries = await readdir(dir, { withFileTypes: true });
  if (remaining === null && entries.some((entry) => SHA256_HEX.test(entry.name))) {
    throw new Error("Folio items.json is missing but snapshots remain. Restore the matching index from backup.");
  }
  const live = new Set(remaining?.map((item) => item.fileMeta?.vaultBlobId));
  for (const entry of entries) {
    const owned = SHA256_HEX.test(entry.name) || /^\.folio-[0-9a-f-]{36}\.tmp$/.test(entry.name);
    if (owned && !live.has(entry.name) && (entry.isFile() || entry.isSymbolicLink())) {
      await rm(path.join(dir, entry.name), { force: true });
    }
  }
}

// src/backend/index.ts
var kinds = ["todo", "bookmark", "read_later", "file"];
var statuses = ["open", "done", "unread", "reading", "archived"];
var PAGE_BUDGET = 2 * 1024 * 1024 - 256;
function itemBytes(item) {
  const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
  if (bytes > PAGE_BUDGET) throw Error("Item exceeds the 2 MiB Host RPC limit; shorten its text");
  return bytes;
}
function object(value, name) {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(name + " must be an object");
  return value;
}
function string(value, name) {
  if (typeof value !== "string") throw Error(name + " must be a string");
  return value;
}
function required(value, name) {
  const result = string(value, name).trim();
  if (!result) throw Error(name + " must not be empty");
  return result;
}
function integer(value, name) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error(name + " must be a nonnegative integer");
  return value;
}
function oneOf(value, choices, name) {
  if (!choices.includes(value)) throw Error("Invalid " + name);
  return value;
}
function strings(value, name) {
  if (!Array.isArray(value)) throw Error(name + " must be an array");
  return [...new Set(value.map((v) => required(v, name)))];
}
function sourceRef(value) {
  const input = object(value, "source");
  const result = {};
  for (const key of [
    "nodeId",
    "nodeName",
    "workspaceId",
    "workspaceTitle",
    "cwd",
    "threadId",
    "threadTitle",
    "harnessId",
    "blockId",
    "excerpt",
    "filePath"
  ]) {
    if (input[key] !== void 0) result[key] = string(input[key], "source." + key);
  }
  if (input.lineHint !== void 0) result.lineHint = integer(input.lineHint, "source.lineHint");
  return result;
}
function editFields(p) {
  const edits = {};
  if (p.kind !== void 0) edits.kind = oneOf(p.kind, kinds, "kind");
  if (p.title !== void 0) edits.title = required(p.title, "title");
  if (p.status !== void 0) edits.status = oneOf(p.status, statuses, "status");
  for (const key of ["content", "command", "note"])
    if (p[key] !== void 0) edits[key] = string(p[key], key);
  if (p.tags !== void 0) edits.tags = strings(p.tags, "tags");
  if (p.priority !== void 0) edits.priority = oneOf(p.priority, ["low", "normal", "high"], "priority");
  if (p.pinned !== void 0) {
    if (typeof p.pinned !== "boolean") throw Error("pinned must be a boolean");
    edits.pinned = p.pinned;
  }
  return edits;
}
function storedItems(value) {
  const data = object(value, "index");
  if (data.version !== 1 || !Array.isArray(data.items)) throw Error("Unsupported Folio index");
  const seen = /* @__PURE__ */ new Set();
  for (const raw of data.items) {
    const item = object(raw, "stored item"), edits = editFields(item);
    const id = required(item.id, "id");
    if (seen.has(id) || !edits.kind || !edits.status || !edits.title || edits.content === void 0 || !edits.tags || !edits.priority || edits.pinned === void 0) throw Error("Invalid stored item: " + id);
    seen.add(id);
    for (const key of ["createdAt", "updatedAt", ...item.completedAt === void 0 ? [] : ["completedAt"]])
      if (!Number.isFinite(Date.parse(string(item[key], key)))) throw Error("Invalid stored timestamp: " + id);
    if (item.source !== void 0) sourceRef(item.source);
    if (edits.kind === "file" || item.fileMeta !== void 0) {
      const meta = object(item.fileMeta, "stored fileMeta");
      required(meta.fileName, "fileName");
      integer(meta.byteSize, "byteSize");
      for (const key of ["relativePath", "absolutePath", "mimeType", "sha256", "vaultBlobId"])
        if (meta[key] !== void 0) string(meta[key], key);
      if (typeof meta.hasLocalSnapshot !== "boolean" || meta.sha256 !== void 0 && !SHA256_HEX.test(meta.sha256) || (meta.hasLocalSnapshot ? typeof meta.vaultBlobId !== "string" || !SHA256_HEX.test(meta.vaultBlobId) || meta.sha256 !== meta.vaultBlobId : meta.vaultBlobId !== void 0))
        throw Error("Invalid stored snapshot metadata: " + id);
    }
  }
  return data.items;
}
async function load(path2) {
  const handle = await open2(path2, constants2.O_RDONLY | constants2.O_NOFOLLOW | constants2.O_NONBLOCK).catch((err) => {
    if (err.code !== "ENOENT") throw err;
    return null;
  });
  if (!handle) return null;
  try {
    if (!(await handle.stat()).isFile()) throw Error("Invalid Folio index file");
    return storedItems(JSON.parse(await handle.readFile("utf8")));
  } finally {
    await handle.close();
  }
}
function sortItems(items) {
  return items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
}
function byKindStatus(items, p) {
  const kind = p.kind === void 0 ? void 0 : oneOf(p.kind, kinds, "kind");
  const status = p.status === void 0 ? void 0 : oneOf(p.status, statuses, "status");
  return items.filter((item) => (!kind || kind === item.kind) && (!status || status === item.status));
}
function list(items, p) {
  const query = p.query === void 0 ? "" : string(p.query, "query").trim().toLowerCase();
  const tag = p.tag === void 0 ? void 0 : string(p.tag, "tag");
  const workspace = p.workspaceId === void 0 ? void 0 : string(p.workspaceId, "workspaceId");
  const thread = p.threadId === void 0 ? void 0 : string(p.threadId, "threadId");
  const limit = p.limit === void 0 ? 100 : integer(p.limit, "limit");
  const offset = p.offset === void 0 ? 0 : integer(p.offset, "offset");
  const matched = byKindStatus(items, p).filter((item) => {
    if (tag !== void 0 && !item.tags.includes(tag)) return false;
    if (workspace !== void 0 && item.source?.workspaceId !== workspace) return false;
    if (thread !== void 0 && item.source?.threadId !== thread) return false;
    return !query || [
      item.title,
      item.content,
      item.command,
      item.note,
      ...item.tags,
      item.fileMeta?.fileName,
      item.fileMeta?.relativePath,
      item.fileMeta?.absolutePath,
      ...Object.values(item.source ?? {})
    ].some((value) => String(value ?? "").toLowerCase().includes(query));
  });
  const total = matched.length;
  const page = [];
  let bytes = 0;
  for (const item of sortItems(matched).slice(offset, offset + limit)) {
    bytes += itemBytes(item);
    if (bytes > PAGE_BUDGET) break;
    page.push(item);
  }
  return { items: page, total, hasMore: offset + page.length < total };
}
function stats(items, p) {
  const workspace = p.workspaceId === void 0 ? void 0 : string(p.workspaceId, "workspaceId");
  const byKind = { todo: 0, bookmark: 0, read_later: 0, file: 0 };
  const workspaces = /* @__PURE__ */ new Map();
  const cutoff = Date.now() - 7 * 864e5;
  let total = 0, openTodos = 0, completedTodos = 0, unreadReadLater = 0, readingReadLater = 0, totalFileBytes = 0, recentActivityCount7d = 0;
  for (const item of items) {
    const workspaceId = item.source?.workspaceId;
    if (workspace !== void 0 && workspace !== workspaceId) continue;
    total++;
    byKind[item.kind]++;
    if (item.kind === "todo") {
      if (item.status === "done") completedTodos++;
      else if (item.status !== "archived") openTodos++;
    }
    if (item.kind === "read_later") {
      if (item.status === "unread") unreadReadLater++;
      if (item.status === "reading") readingReadLater++;
    }
    if (item.kind === "file") totalFileBytes += item.fileMeta?.byteSize ?? 0;
    if (Date.parse(item.updatedAt) >= cutoff || Date.parse(item.createdAt) >= cutoff) recentActivityCount7d++;
    const workspaceTitle = item.source?.workspaceTitle?.trim() || "未关联项目";
    const key = workspaceId === void 0 ? "title:" + workspaceTitle : "id:" + workspaceId;
    const group = workspaces.get(key);
    if (group) group.count++;
    else workspaces.set(key, { ...workspaceId === void 0 ? {} : { workspaceId }, workspaceTitle, count: 1 });
  }
  const byWorkspace = [...workspaces.values()].sort((a, b) => b.count - a.count || a.workspaceTitle.localeCompare(b.workspaceTitle));
  return {
    total,
    byKind,
    openTodos,
    completedTodos,
    unreadReadLater,
    readingReadLater,
    totalFileBytes,
    byWorkspace,
    recentActivityCount7d
  };
}
async function activate(ctx) {
  const dir = ctx.dataDir, index = join(dir, "items.json");
  await mkdir2(dir, { recursive: true, mode: 448 });
  const loaded = await load(index);
  await collectBlobs(dir, loaded);
  let items = loaded ?? [];
  if (loaded === null) await save(items);
  const staleIndex = /^\.items-[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\.tmp$/;
  for (const entry of await readdir2(dir, { withFileTypes: true })) {
    if (entry.isFile() && staleIndex.test(entry.name)) await rm2(join(dir, entry.name), { force: true });
  }
  let tail = Promise.resolve();
  function handle(method, fn) {
    ctx.handle("folio/" + method, (raw) => {
      const result = tail.then(() => fn(object(raw ?? {}, "params")));
      tail = result.catch(() => {
      });
      return result;
    });
  }
  async function save(next) {
    const temp = join(dir, ".items-" + randomUUID2() + ".tmp");
    const handle2 = await open2(temp, "wx", 384);
    try {
      try {
        await handle2.writeFile(JSON.stringify({ version: 1, items: next }));
        await handle2.sync();
      } finally {
        await handle2.close();
      }
      await rename2(temp, index);
      items = next;
      if (process.platform !== "win32") {
        const directory = await open2(dir, "r");
        try {
          await directory.sync();
        } finally {
          await directory.close();
        }
      }
    } finally {
      await rm2(temp, { force: true });
    }
  }
  function get(idValue) {
    const id = required(idValue, "id");
    const item = items.find((row) => row.id === id);
    if (!item) throw Error("Folio item not found: " + id);
    return item;
  }
  handle("health", () => ({
    ok: true,
    extensionId: "the-folio",
    version: "0.3.1",
    protocolVersion: 1,
    dataDir: dir,
    itemCount: items.length
  }));
  handle("items/list", (p) => list(items, p));
  handle("items/get", (p) => ({ item: get(p.id) }));
  handle("items/create", async (p) => {
    const fields = editFields(p);
    const kind = oneOf(p.kind, kinds, "kind"), title = required(p.title, "title");
    const now = (/* @__PURE__ */ new Date()).toISOString();
    const item = {
      id: randomUUID2(),
      status: kind === "read_later" ? "unread" : "open",
      content: "",
      tags: [],
      priority: "normal",
      pinned: false,
      ...fields,
      kind,
      title,
      createdAt: now,
      updatedAt: now
    };
    if (p.source !== void 0) item.source = sourceRef(p.source);
    if (item.status === "done") item.completedAt = now;
    if (p.captureWorkspaceFile !== void 0 && typeof p.captureWorkspaceFile !== "boolean")
      throw Error("captureWorkspaceFile must be a boolean");
    if (kind !== "file" && (p.fileContentBase64 !== void 0 || p.captureWorkspaceFile === true))
      throw Error("Snapshot capture requires a file item");
    if (kind === "file" || p.fileMeta !== void 0)
      item.fileMeta = await prepareFile(dir, title, item.source, p);
    try {
      itemBytes(item);
      await save([item, ...items]);
    } catch (error) {
      if (item.fileMeta?.hasLocalSnapshot) await collectBlobs(dir, items);
      throw error;
    }
    return { item };
  });
  handle("items/update", async (p) => {
    const old = get(p.id);
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(old.updatedAt) + 1)).toISOString();
    const item = { ...old, ...editFields(p), updatedAt };
    if (p.status === "done" && old.status !== "done") item.completedAt = updatedAt;
    if (p.status === "open") delete item.completedAt;
    if (item.kind === "file" && !item.fileMeta) item.fileMeta = await prepareFile(dir, item.title, item.source, {});
    itemBytes(item);
    await save([item, ...items.filter((row) => row.id !== item.id)]);
    return { item };
  });
  handle("items/delete", async (p) => {
    if (p.id === void 0 && p.ids === void 0) throw Error("Pass id or ids");
    const ids = new Set(p.ids === void 0 ? [] : strings(p.ids, "ids"));
    if (p.id !== void 0) ids.add(required(p.id, "id"));
    const deletedIds = items.filter((item) => ids.has(item.id)).map((item) => item.id);
    if (deletedIds.length) await save(items.filter((item) => !ids.has(item.id)));
    await collectBlobs(dir, items);
    return { deletedIds };
  });
  handle("files/read", (p) => readFileRpc(dir, p.id === void 0 ? void 0 : get(p.id), p));
  handle("stats", (p) => stats(items, p));
  handle("export", (p) => {
    const format = oneOf(p.format, ["markdown", "json"], "format");
    const ids = p.ids === void 0 ? void 0 : new Set(strings(p.ids, "ids"));
    const selected = byKindStatus(items, p).filter((item) => !ids || ids.has(item.id));
    return exportItems(sortItems(selected), format);
  });
  return async () => {
    await tail;
  };
}
export {
  activate
};
