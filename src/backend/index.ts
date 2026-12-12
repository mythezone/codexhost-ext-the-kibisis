import { randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { mkdir, open, readdir, rename, rm } from "node:fs/promises";
import { join } from "node:path";
import type { FolioItem, FolioItemKind, FolioSourceRef } from "../types.js";
import { exportItems } from "./export.js";
import { collectBlobs, prepareFile, readFileRpc, SHA256_HEX } from "./files.js";

type Params = Record<string, unknown>;
const kinds = ["todo", "bookmark", "read_later", "file"] as const;
const statuses = ["open", "done", "unread", "reading", "archived"] as const;
// Reserve space for the Host's {id,ok,value} envelope and list metadata inside its 2 MiB IPC frame.
const PAGE_BUDGET = 2 * 1024 * 1024 - 256;

function itemBytes(item: FolioItem) {
  const bytes = Buffer.byteLength(JSON.stringify(item)) + 1;
  if (bytes > PAGE_BUDGET) throw Error("Item exceeds the 2 MiB Host RPC limit; shorten its text");
  return bytes;
}

function object(value: unknown, name: string): Params {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error(name + " must be an object");
  return value as Params;
}

function string(value: unknown, name: string): string {
  if (typeof value !== "string") throw Error(name + " must be a string");
  return value;
}

function required(value: unknown, name: string): string {
  const result = string(value, name).trim();
  if (!result) throw Error(name + " must not be empty");
  return result;
}

function integer(value: unknown, name: string): number {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0)
    throw Error(name + " must be a nonnegative integer");
  return value;
}

function oneOf<T extends string>(value: unknown, choices: readonly T[], name: string): T {
  if (!choices.includes(value as T)) throw Error("Invalid " + name);
  return value as T;
}

function strings(value: unknown, name: string): string[] {
  if (!Array.isArray(value)) throw Error(name + " must be an array");
  return [...new Set(value.map(v => required(v, name)))];
}

function sourceRef(value: unknown): FolioSourceRef {
  const input = object(value, "source");
  const result: FolioSourceRef = {};
  for (const key of ["nodeId", "nodeName", "workspaceId", "workspaceTitle", "cwd", "threadId",
    "threadTitle", "harnessId", "blockId", "excerpt", "filePath"] as const) {
    if (input[key] !== undefined) result[key] = string(input[key], "source." + key);
  }
  if (input.lineHint !== undefined) result.lineHint = integer(input.lineHint, "source.lineHint");
  return result;
}

function editFields(p: Params) {
  const edits: Partial<Pick<FolioItem,
    "kind" | "title" | "status" | "content" | "command" | "note" | "tags" | "priority" | "pinned">> = {};
  if (p.kind !== undefined) edits.kind = oneOf(p.kind, kinds, "kind");
  if (p.title !== undefined) edits.title = required(p.title, "title");
  if (p.status !== undefined) edits.status = oneOf(p.status, statuses, "status");
  for (const key of ["content", "command", "note"] as const)
    if (p[key] !== undefined) edits[key] = string(p[key], key);
  if (p.tags !== undefined) edits.tags = strings(p.tags, "tags");
  if (p.priority !== undefined) edits.priority = oneOf(p.priority, ["low", "normal", "high"] as const, "priority");
  if (p.pinned !== undefined) {
    if (typeof p.pinned !== "boolean") throw Error("pinned must be a boolean");
    edits.pinned = p.pinned;
  }
  return edits;
}

function storedItems(value: unknown): FolioItem[] {
  const data = object(value, "index");
  if (data.version !== 1 || !Array.isArray(data.items)) throw Error("Unsupported Folio index");
  const seen = new Set<string>();
  for (const raw of data.items) {
    const item = object(raw, "stored item"), edits = editFields(item);
    const id = required(item.id, "id");
    if (seen.has(id) || !edits.kind || !edits.status || !edits.title || edits.content === undefined ||
      !edits.tags || !edits.priority || edits.pinned === undefined) throw Error("Invalid stored item: " + id);
    seen.add(id);
    for (const key of ["createdAt", "updatedAt", ...(item.completedAt === undefined ? [] : ["completedAt"])])
      if (!Number.isFinite(Date.parse(string(item[key], key)))) throw Error("Invalid stored timestamp: " + id);
    if (item.source !== undefined) sourceRef(item.source);
    if (edits.kind === "file" || item.fileMeta !== undefined) {
      const meta = object(item.fileMeta, "stored fileMeta");
      required(meta.fileName, "fileName");
      integer(meta.byteSize, "byteSize");
      for (const key of ["relativePath", "absolutePath", "mimeType", "sha256", "vaultBlobId"])
        if (meta[key] !== undefined) string(meta[key], key);
      if (typeof meta.hasLocalSnapshot !== "boolean" ||
        (meta.sha256 !== undefined && !SHA256_HEX.test(meta.sha256 as string)) ||
        (meta.hasLocalSnapshot
          ? typeof meta.vaultBlobId !== "string" || !SHA256_HEX.test(meta.vaultBlobId) || meta.sha256 !== meta.vaultBlobId
          : meta.vaultBlobId !== undefined))
        throw Error("Invalid stored snapshot metadata: " + id);
    }
  }
  return data.items as FolioItem[];
}

async function load(path: string) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK).catch(err => {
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

function sortItems(items: FolioItem[]) {
  return items.sort((a, b) => Number(b.pinned) - Number(a.pinned) || b.updatedAt.localeCompare(a.updatedAt));
}

function byKindStatus(items: FolioItem[], p: Params) {
  const kind = p.kind === undefined ? undefined : oneOf(p.kind, kinds, "kind");
  const status = p.status === undefined ? undefined : oneOf(p.status, statuses, "status");
  return items.filter(item => (!kind || kind === item.kind) && (!status || status === item.status));
}

function list(items: FolioItem[], p: Params) {
  const query = p.query === undefined ? "" : string(p.query, "query").trim().toLowerCase();
  const tag = p.tag === undefined ? undefined : string(p.tag, "tag");
  const workspace = p.workspaceId === undefined ? undefined : string(p.workspaceId, "workspaceId");
  const thread = p.threadId === undefined ? undefined : string(p.threadId, "threadId");
  const limit = p.limit === undefined ? 100 : integer(p.limit, "limit");
  const offset = p.offset === undefined ? 0 : integer(p.offset, "offset");
  const matched = byKindStatus(items, p).filter(item => {
    if (tag !== undefined && !item.tags.includes(tag)) return false;
    if (workspace !== undefined && item.source?.workspaceId !== workspace) return false;
    if (thread !== undefined && item.source?.threadId !== thread) return false;
    return !query || [item.title, item.content, item.command, item.note, ...item.tags,
      item.fileMeta?.fileName, item.fileMeta?.relativePath, item.fileMeta?.absolutePath,
      ...Object.values(item.source ?? {})].some(value => String(value ?? "").toLowerCase().includes(query));
  });
  const total = matched.length;
  const page: FolioItem[] = [];
  let bytes = 0;
  for (const item of sortItems(matched).slice(offset, offset + limit)) {
    bytes += itemBytes(item);
    if (bytes > PAGE_BUDGET) break;
    page.push(item);
  }
  return { items: page, total, hasMore: offset + page.length < total };
}

function stats(items: FolioItem[], p: Params) {
  const workspace = p.workspaceId === undefined ? undefined : string(p.workspaceId, "workspaceId");
  const byKind: Record<FolioItemKind, number> = { todo: 0, bookmark: 0, read_later: 0, file: 0 };
  const workspaces = new Map<string, { workspaceId?: string; workspaceTitle: string; count: number }>();
  const cutoff = Date.now() - 7 * 86400_000;
  let total = 0, openTodos = 0, completedTodos = 0, unreadReadLater = 0, readingReadLater = 0,
    totalFileBytes = 0, recentActivityCount7d = 0;
  for (const item of items) {
    const workspaceId = item.source?.workspaceId;
    if (workspace !== undefined && workspace !== workspaceId) continue;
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
    const key = workspaceId === undefined ? "title:" + workspaceTitle : "id:" + workspaceId;
    const group = workspaces.get(key);
    if (group) group.count++;
    else workspaces.set(key, { ...(workspaceId === undefined ? {} : { workspaceId }), workspaceTitle, count: 1 });
  }
  const byWorkspace = [...workspaces.values()].sort((a, b) =>
    b.count - a.count || a.workspaceTitle.localeCompare(b.workspaceTitle));
  return { total, byKind, openTodos, completedTodos, unreadReadLater, readingReadLater,
    totalFileBytes, byWorkspace, recentActivityCount7d };
}

export async function activate(ctx: {
  dataDir: string;
  handle(method: string, handler: (params: unknown) => Promise<unknown>): void;
}) {
  const dir = ctx.dataDir, index = join(dir, "items.json");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const loaded = await load(index);
  await collectBlobs(dir, loaded);
  let items = loaded ?? [];
  // Commit an empty index before the first capture can leave an orphaned blob.
  if (loaded === null) await save(items);
  const staleIndex = /^\.items-[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}\.tmp$/;
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    if (entry.isFile() && staleIndex.test(entry.name)) await rm(join(dir, entry.name), { force: true });
  }
  let tail: Promise<unknown> = Promise.resolve();

  function handle(method: string, fn: (p: Params) => unknown) {
    ctx.handle("folio/" + method, (raw) => {
      const result = tail.then(() => fn(object(raw ?? {}, "params")));
      tail = result.catch(() => {});
      return result;
    });
  }

  async function save(next: FolioItem[]) {
    const temp = join(dir, ".items-" + randomUUID() + ".tmp");
    const handle = await open(temp, "wx", 0o600);
    try {
      try {
        await handle.writeFile(JSON.stringify({ version: 1, items: next }));
        await handle.sync();
      } finally {
        await handle.close();
      }
      await rename(temp, index);
      items = next;
      if (process.platform !== "win32") {
        const directory = await open(dir, "r");
        try { await directory.sync(); } finally { await directory.close(); }
      }
    } finally {
      await rm(temp, { force: true });
    }
  }

  function get(idValue: unknown) {
    const id = required(idValue, "id");
    const item = items.find(row => row.id === id);
    if (!item) throw Error("Folio item not found: " + id);
    return item;
  }

  handle("health", () => ({ ok: true, extensionId: "the-folio", version: "0.3.1",
    protocolVersion: 1, dataDir: dir, itemCount: items.length }));
  handle("items/list", p => list(items, p));
  handle("items/get", p => ({ item: get(p.id) }));
  handle("items/create", async p => {
    const fields = editFields(p);
    const kind = oneOf(p.kind, kinds, "kind"), title = required(p.title, "title");
    const now = new Date().toISOString();
    const item: FolioItem = { id: randomUUID(), status: kind === "read_later" ? "unread" : "open",
      content: "", tags: [], priority: "normal", pinned: false,
      ...fields, kind, title, createdAt: now, updatedAt: now };
    if (p.source !== undefined) item.source = sourceRef(p.source);
    if (item.status === "done") item.completedAt = now;
    if (p.captureWorkspaceFile !== undefined && typeof p.captureWorkspaceFile !== "boolean")
      throw Error("captureWorkspaceFile must be a boolean");
    if (kind !== "file" && (p.fileContentBase64 !== undefined || p.captureWorkspaceFile === true))
      throw Error("Snapshot capture requires a file item");
    if (kind === "file" || p.fileMeta !== undefined)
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
  handle("items/update", async p => {
    const old = get(p.id);
    const updatedAt = new Date(Math.max(Date.now(), Date.parse(old.updatedAt) + 1)).toISOString();
    const item: FolioItem = { ...old, ...editFields(p), updatedAt };
    if (p.status === "done" && old.status !== "done") item.completedAt = updatedAt;
    if (p.status === "open") delete item.completedAt;
    if (item.kind === "file" && !item.fileMeta) item.fileMeta = await prepareFile(dir, item.title, item.source, {});
    itemBytes(item);
    await save([item, ...items.filter(row => row.id !== item.id)]);
    return { item };
  });
  handle("items/delete", async p => {
    if (p.id === undefined && p.ids === undefined) throw Error("Pass id or ids");
    const ids = new Set(p.ids === undefined ? [] : strings(p.ids, "ids"));
    if (p.id !== undefined) ids.add(required(p.id, "id"));
    const deletedIds = items.filter(item => ids.has(item.id)).map(item => item.id);
    if (deletedIds.length) await save(items.filter(item => !ids.has(item.id)));
    await collectBlobs(dir, items);
    return { deletedIds };
  });
  handle("files/read", p => readFileRpc(dir, p.id === undefined ? undefined : get(p.id), p));
  handle("stats", p => stats(items, p));
  handle("export", p => {
    const format = oneOf(p.format, ["markdown", "json"] as const, "format");
    const ids = p.ids === undefined ? undefined : new Set(strings(p.ids, "ids"));
    const selected = byKindStatus(items, p).filter(item => !ids || ids.has(item.id));
    return exportItems(sortItems(selected), format);
  });
  return async () => { await tail; };
}
