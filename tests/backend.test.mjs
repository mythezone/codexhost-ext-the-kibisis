import assert from "node:assert/strict";
import { mkdtemp, mkdir, readdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { activate } from "../dist/backend/index.mjs";

async function boot(dir) {
  const handlers = new Map();
  const dispose = await activate({ dataDir: dir, handle: (name, fn) => handlers.set(name, fn) });
  const call = async (method, p) => {
    const result = await handlers.get("folio/" + method)(p);
    // The real Host rejects explicitly undefined optional values, even nested inside item metadata.
    JSON.stringify(result, (k, value) => { assert.notEqual(value, undefined, k); return value; });
    return result;
  };
  const create = async (kind, title, fields = {}) => (await call("items/create", { kind, title, ...fields })).item;
  return { handlers, dispose, call, create };
}

async function fixture(t) {
  const dir = await mkdtemp(join(tmpdir(), "folio-backend-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return { dir, ...await boot(dir) };
}

test("activates exactly nine stable methods; defaults and full provenance round-trip", async t => {
  const { handlers, dir, call, create } = await fixture(t);
  assert.deepEqual([...handlers.keys()].sort(), [
    "health", "items/list", "items/get", "items/create", "items/update", "items/delete", "files/read", "stats", "export",
  ].map(name => "folio/" + name).sort());
  assert.deepEqual(await call("health"), { ok: true, extensionId: "the-folio", version: "0.3.1",
    protocolVersion: 1, dataDir: dir, itemCount: 0 });
  const source = { nodeId: "n", nodeName: "Node", workspaceId: "w", workspaceTitle: "Workspace",
    cwd: "/srv/app", threadId: "t", threadTitle: "Deploy", harnessId: "codex", blockId: "b",
    excerpt: "excerpt", filePath: "a.md", lineHint: 4 };
  const cmd = "printf 'manual only'";
  const todo = await create("todo", "Deploy safely", { source, command: cmd, note: "owner note",
    tags: ["ops", "ops", "部署"], content: "body", pinned: true, priority: "high" });
  assert.deepEqual(todo, { id: todo.id, title: "Deploy safely", kind: "todo", status: "open",
    content: "body", command: cmd, note: "owner note", tags: ["ops", "部署"], priority: "high",
    pinned: true, source, createdAt: todo.createdAt, updatedAt: todo.createdAt });
  assert.equal(new Date(todo.createdAt).toISOString(), todo.createdAt);
  assert.deepEqual(await call("items/get", { id: todo.id }), { item: todo });
  for (const [kind, status] of [["read_later", "unread"], ["bookmark", "open"], ["file", "open"]]) {
    const item = await create(kind, kind);
    assert.deepEqual([item.status, item.priority, item.pinned, item.content, item.tags], [status, "normal", false, "", []]);
  }
  assert.equal((await call("health")).itemCount, 4);
});

test("list intersects filters, searches command and provenance, and paginates sorted items", async t => {
  const { create, call } = await fixture(t);
  const shared = { tags: ["deploy"], source: { threadId: "t", workspaceId: "ws", excerpt: "原文" } };
  const first = await create("todo", "First", { ...shared, pinned: true, command: "RunUpgrade" });
  const second = await create("todo", "Second", { ...shared, status: "done", command: "RunUpgrade" });
  const third = await create("bookmark", "Third");
  const updated = (await call("items/update", { id: second.id, note: "Later" })).item;
  const { items, total, hasMore } = await call("items/list", { limit: 1 });
  assert.deepEqual([items[0].id, total, hasMore], [first.id, 3, true]);
  assert.deepEqual(await call("items/list", { limit: 1, offset: 1 }), { items: [updated], total: 3, hasMore: true });
  assert.deepEqual((await call("items/list", { offset: 2 })).items, [third]);
  assert.deepEqual(await call("items/list", { kind: "todo", status: "done", query: "UPgrade",
    tag: "deploy", workspaceId: "ws", threadId: "t" }), { items: [updated], total: 1, hasMore: false });
  assert.equal((await call("items/list", { query: "原文" })).total, 2);
  assert.equal((await call("items/list", { workspaceId: "missing" })).total, 0);
  assert.deepEqual(await call("items/list", { limit: 0 }), { items: [], total: 3, hasMore: true });
  assert.deepEqual(await call("items/list", { offset: 4 }), { items: [], total: 3, hasMore: false });
});

test("update applies only editable fields, preserves file links, and stamps status transitions", async t => {
  const { call, create } = await fixture(t);
  const before = await create("todo", "old");
  const fields = { kind: "bookmark", status: "done", title: "new", content: "edited", note: "note",
    command: "ls", tags: ["n"], priority: "low", pinned: true };
  const { item } = await call("items/update", { ...fields, id: before.id, createdAt: "forged" });
  assert.deepEqual(item, { ...before, ...fields, updatedAt: item.updatedAt, completedAt: item.updatedAt });
  assert.ok(item.updatedAt > before.updatedAt);
  const edit = async p => (await call("items/update", { id: item.id, ...p })).item;
  assert.equal((await edit({ status: "done" })).completedAt, item.completedAt);
  assert.equal((await edit({ status: "archived" })).completedAt, item.completedAt);
  assert.equal("completedAt" in await edit({ status: "open" }), false);
  assert.equal((await create("todo", "done already", { status: "done" })).completedAt !== undefined, true);
  const attachment = await create("bookmark", "linked document", { fileMeta: { fileName: "manual.md", byteSize: 500 } });
  const changed = (await call("items/update", { id: attachment.id, kind: "file" })).item;
  assert.deepEqual(changed.fileMeta, attachment.fileMeta);
  const emptyFile = await edit({ kind: "file" });
  assert.equal(emptyFile.fileMeta.hasLocalSnapshot, false);
});

test("long articles paginate by UTF-8 wire bytes and oversized mutations never persist", async t => {
  const { create, call, dir } = await fixture(t);
  const long = "收藏".repeat(180_000), max = 2 * 1024 * 1024;
  const first = await create("read_later", "Article A", { content: long });
  const second = await create("read_later", "Article B", { content: long });
  const page = await call("items/list", { limit: 500 });
  assert.deepEqual(page, { items: [second], total: 2, hasMore: true });
  assert.ok(Buffer.byteLength(JSON.stringify({ id: Number.MAX_SAFE_INTEGER, ok: true, value: page })) < max);
  const next = await call("items/list", { limit: 500, offset: page.items.length });
  assert.deepEqual(next, { items: [first], total: 2, hasMore: false });
  await assert.rejects(call("items/update", { id: first.id, note: long }), /2 MiB/);
  assert.deepEqual((await call("items/get", { id: first.id })).item, first);
  const params = { title: "large", kind: "file", content: "x".repeat(max - 240), fileContentBase64: "YQ==" };
  assert.ok(Buffer.byteLength(JSON.stringify({ op: "invoke", id: 1, method: "folio/items/create", params })) < max);
  await assert.rejects(call("items/create", params), /2 MiB/);
  assert.equal((await call("health")).itemCount, 2);
  assert.deepEqual(await readdir(join(dir, "blobs")), []);
});

test("stats match reMU counts, scoped workspaces and recent activity across restart", async t => {
  const { create, dir, dispose } = await fixture(t);
  const w = { source: { workspaceId: "w", workspaceTitle: "Work" } };
  const old = await create("todo", "open", w);
  await create("todo", "completed", { ...w, status: "done" });
  await create("todo", "archived", { status: "archived" });
  await create("read_later", "unread", w);
  await create("read_later", "reading", { ...w, status: "reading" });
  await create("bookmark", "linked", { source: { workspaceTitle: "Home" }, fileMeta: { byteSize: 99 } });
  await create("file", "five", { ...w, fileContentBase64: "YWJjZGU=" });
  await dispose();
  const path = join(dir, "items.json");
  const disk = JSON.parse(await readFile(path));
  const entry = disk.items.find(item => item.id === old.id);
  entry.createdAt = entry.updatedAt = "2000-01-01T00:00:00.000Z";
  await writeFile(path, JSON.stringify(disk));
  const { call } = await boot(dir);
  assert.deepEqual(await call("stats", { workspaceId: "w" }), {
    total: 5, byKind: { todo: 2, bookmark: 0, read_later: 2, file: 1 },
    openTodos: 1, completedTodos: 1, unreadReadLater: 1, readingReadLater: 1, totalFileBytes: 5,
    byWorkspace: [{ workspaceId: "w", workspaceTitle: "Work", count: 5 }], recentActivityCount7d: 4,
  });
  const all = await call("stats");
  assert.deepEqual([all.total, all.openTodos, all.totalFileBytes, all.recentActivityCount7d], [7, 1, 5, 6]);
  assert.deepEqual(all.byWorkspace.map(w => w.workspaceTitle).sort(), ["Home","Work","未关联项目"]);
});

test("export intersects IDs/kind/status; Markdown provenance and multiline code plus complete JSON", async t => {
  const { create, call } = await fixture(t);
  const command = "echo ok\n# ```";
  const todo = await create("todo", "Manual", { command, note: "when ready",
    source: { threadId: "tt", workspaceTitle: "WW", blockId: "bb", lineHint: 9 } });
  const book = await create("bookmark", "Note", { status: "archived" });
  await create("file", "Not selected");
  const md = await call("export", { format: "markdown", ids: [todo.id, book.id, book.id] });
  assert.deepEqual([md.format, md.mimeType, md.itemCount], ["markdown", "text/markdown", 2]);
  assert.match(md.fileName, /\.md$/);
  for (const part of ["## Todos", "## Bookmarks", "````sh\n" + command + "\n````", "when ready",
    "threadId: tt", "workspaceTitle: WW", "blockId: bb", "lineHint: 9", todo.createdAt, md.generatedAt]) {
    assert.ok(md.content.includes(part), part);
  }
  assert.ok(!md.content.includes("Not selected"));
  const json = await call("export", { format: "json", ids: [todo.id, book.id], kind: "bookmark", status: "archived" });
  assert.deepEqual([json.format, json.mimeType, json.itemCount], ["json", "application/json", 1]);
  assert.match(json.fileName, /\.json$/);
  const doc = JSON.parse(json.content);
  assert.deepEqual([doc.items, doc.itemCount, doc.exportedAt], [[book], 1, json.generatedAt]);
  assert.equal((await call("export", { format: "json", ids: [] })).itemCount, 0);
  assert.equal((await call("export", { format: "markdown" })).itemCount, 3);
});

test("missing IDs, invalid params and concurrent CRUD leave consistent durable state", async t => {
  const { dir, create, call, dispose } = await fixture(t);
  const created = await Promise.all(Array.from({ length: 16 }, (_, i) => create("todo", "t" + i)));
  const ids = created.map(item => item.id);
  assert.equal(new Set(ids).size, 16);
  await Promise.all([call("items/update", { id: ids[1], title: "changed" }),
    call("items/update", { id: ids[1], pinned: true })]);
  for (const [name, p] of [
    ["items/get", { id: "missing" }], ["items/list", { limit: -1 }], ["items/list", { offset: 0.5 }],
    ["items/list", { kind: "x" }], ["items/list", { status: "x" }], ["items/list", { tag: true }],
    ["items/create", { kind: "todo", title: "   " }], ["items/create", { kind: "oops", title: "bad" }],
    ["items/create", { kind: "todo", title: "bad", fileContentBase64: "AA==" }],
    ["items/create", { kind: "todo", title: "bad", source: { lineHint: -1 } }],
    ["items/update", { id: ids[0], command: 1 }], ["items/update", { id: ids[0], pinned: "true" }],
    ["items/update", { id: ids[0], tags: ["a", 0] }], ["items/update", { id: ids[0], priority: "urgent" }],
    ["items/delete", {}], ["items/delete", { ids: [ids[0], 1] }], ["items/delete", { ids: "oops" }],
    ["export", { format: "unsupported" }], ["files/read", { id: "missing" }],
  ]) await assert.rejects(call(name, p));
  assert.deepEqual(await call("items/delete", { id: ids[0], ids: [ids[0], "missing"] }), { deletedIds: [ids[0]] });
  assert.deepEqual(await call("items/delete", { id: ids[0] }), { deletedIds: [] });
  await dispose();
  const again = await boot(dir);
  assert.equal((await again.call("health")).itemCount, 15);
  assert.deepEqual((await again.call("items/get", { id: ids[1] })).item,
    (await call("items/get", { id: ids[1] })).item);
  const row = (await again.call("items/get", { id: ids[1] })).item;
  assert.equal(row.title, "changed");
  assert.equal(row.pinned, true);
});

test("failed index commit leaves in-memory items intact, a retry works", async t => {
  const { call, create, dir } = await fixture(t);
  const saved = await create("todo", "before");
  const index = join(dir, "items.json"), backup = join(dir, "saved.json");
  await rename(index, backup);
  await mkdir(index);
  await assert.rejects(call("items/update", { id: saved.id, title: "failed" }));
  await assert.rejects(create("file", "failed snapshot", { fileContentBase64: "AQI=" }));
  assert.deepEqual((await call("items/get", { id: saved.id })).item, saved);
  assert.equal((await call("health")).itemCount, 1);
  await rm(index, { recursive: true });
  await rename(backup, index);
  assert.equal((await call("items/update", { id: saved.id, title: "retry" })).item.title, "retry");
  assert.equal((await (await boot(dir)).call("items/get", { id: saved.id })).item.title, "retry");
});

test("startup protects snapshots when the index is missing, malformed, unsupported, or symlinked", async t => {
  const { dir, dispose } = await fixture(t);
  await dispose();
  // An interrupted first capture can leave a blob before its item is committed.
  const orphan = join(dir, "blobs", "0".repeat(64));
  await writeFile(orphan, "unfinished");
  const { create } = await boot(dir);
  await assert.rejects(readFile(orphan), { code: "ENOENT" });
  const file = await create("file", "owned", { fileContentBase64: "YQ==" });
  const index = join(dir, "items.json"), blob = join(dir, "blobs", file.fileMeta.vaultBlobId);
  const valid = await readFile(index, "utf8");
  const stale = join(dir, ".items-00000000-0000-0000-0000-000000000000.tmp");
  const unrelated = join(dir, ".items-personal.tmp");
  await writeFile(stale, "temporary");
  await writeFile(unrelated, "keep");
  for (const bad of ["{", '{"version":2,"items":[]}', '{"version":1,"items":[{}]}',
    valid.replace(file.fileMeta.vaultBlobId, "../invalid")]) {
    await writeFile(index, bad);
    await assert.rejects(boot(dir));
    assert.equal(await readFile(index, "utf8"), bad);
    assert.equal(await readFile(blob, "utf8"), "a");
    assert.equal(await readFile(stale, "utf8"), "temporary");
  }
  await rm(index);
  await assert.rejects(boot(dir), /items\.json.*missing/i);
  assert.equal(await readFile(blob, "utf8"), "a");
  assert.equal(await readFile(stale, "utf8"), "temporary");
  await writeFile(index, valid);
  const recovered = await boot(dir);
  assert.equal((await recovered.call("files/read", { id: file.id })).contentBase64, "YQ==");
  await assert.rejects(readFile(stale), { code: "ENOENT" });
  assert.equal(await readFile(unrelated, "utf8"), "keep");
  assert.equal(await readFile(blob, "utf8"), "a");
  if (process.platform !== "win32") {
    const elsewhere = join(dir, "other");
    await writeFile(elsewhere, '{"version":1,"items":[]}');
    await rm(index);
    await symlink(elsewhere, index);
    await assert.rejects(boot(dir));
    assert.equal(await readFile(blob, "utf8"), "a");
  }
});
