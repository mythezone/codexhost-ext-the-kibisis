import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtemp, mkdir, readdir, rm, symlink, truncate, unlink, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import { activate } from "../dist/backend/index.mjs";

async function fixture(t) {
  const root = await mkdtemp(path.join(os.tmpdir(), "folio-file-"));
  const dataDir = path.join(root, "data");
  const workspace = path.join(root, "work");
  await mkdir(workspace);
  t.after(() => rm(root, { recursive: true, force: true }));
  const handlers = new Map();
  const restart = () => activate({ dataDir, handle: (name, handler) => handlers.set(name, handler) });
  await restart();
  const call = (method, params) => handlers.get("folio/" + method)(params);
  const create = async (params) => (await call("items/create", { kind: "file", title: "附件", ...params })).item;
  const read = (params) => call("files/read", params);
  return { root, workspace, dataDir, restart, call, create, read, blobs: path.join(dataDir, "blobs") };
}

const hashOf = (bytes) => createHash("sha256").update(bytes).digest("hex");

test("binary upload computes metadata, round trips across restart, and shares blob lifetime", async (t) => {
  const { workspace, create, read, restart, blobs, call } = await fixture(t);
  const bytes = Buffer.from([0, 254, 42, 255]);
  const fileContentBase64 = bytes.toString("base64");
  const fileMeta = { fileName: "图.bin", byteSize: 2, sha256: "a".repeat(64), mimeType: "application/test" };
  const item = await create({ fileContentBase64, fileMeta, captureWorkspaceFile: true,
    source: { cwd: workspace, filePath: "missing" } });
  const second = await create({ fileContentBase64, fileMeta });
  assert.deepEqual(item.fileMeta, {
    fileName: "图.bin", byteSize: 4, sha256: hashOf(bytes), mimeType: "application/test",
    vaultBlobId: hashOf(bytes), hasLocalSnapshot: true,
  });
  await restart();
  assert.deepEqual(await read({ id: item.id }), {
    id: item.id, fileName: "图.bin", byteSize: 4, sha256: hashOf(bytes), mimeType: "application/test", contentBase64: fileContentBase64,
  });
  assert.deepEqual(await readdir(blobs), [item.fileMeta.vaultBlobId]);
  await call("items/delete", { id: item.id });
  assert.equal((await read({ id: second.id })).contentBase64, fileContentBase64);
  await call("items/delete", { ids: [second.id] });
  assert.deepEqual(await readdir(blobs), []);
});

test("relative capture snapshots the original bytes, missing snapshots and metadata-only items read live bytes", async (t) => {
  const { workspace, create, blobs, read } = await fixture(t);
  const filePath = path.join(workspace, "notes.md");
  const source = { cwd: workspace, filePath: "notes.md" };
  await writeFile(filePath, "first");
  const captured = await create({ source, captureWorkspaceFile: true });
  assert.equal(captured.fileMeta.fileName, "notes.md");
  const linked = await create({ source, fileMeta: { absolutePath: filePath, relativePath: "notes.md", byteSize: 6,
    vaultBlobId: "../not-a-blob", hasLocalSnapshot: true } });
  assert.equal(linked.fileMeta.hasLocalSnapshot, false);
  assert.equal(linked.fileMeta.vaultBlobId, undefined);
  await writeFile(filePath, "second");
  const live = { fileName: "notes.md", mimeType: "text/markdown", byteSize: 6,
    sha256: hashOf("second"), contentBase64: Buffer.from("second").toString("base64") };
  assert.equal((await read({ id: captured.id })).sha256, hashOf("first"));
  assert.deepEqual(await read({ id: linked.id }), { ...live, id: linked.id });
  assert.deepEqual(await read({ path: "notes.md", cwd: workspace }), live);
  assert.deepEqual(await read({ path: filePath }), live);
  await unlink(path.join(blobs, captured.fileMeta.vaultBlobId));
  assert.deepEqual(await read({ id: captured.id }), { ...live, id: captured.id });
  const sourceOnly = await create({ source });
  assert.deepEqual(await read({ id: sourceOnly.id }), { ...live, id: sourceOnly.id });
});

test("files RPC confines reads and snapshots to a supplied workspace, including symlinks", async (t) => {
  const { root, workspace, create, read, call } = await fixture(t);
  const sibling = path.join(root, "work-other");
  await mkdir(sibling);
  const outside = path.join(sibling, "private");
  await writeFile(outside, "outside");
  await symlink(sibling, path.join(workspace, "alias"), process.platform === "win32" ? "junction" : "dir");
  for (const filePath of ["../work-other/private", outside, "alias/private"]) {
    await assert.rejects(read({ path: filePath, cwd: workspace }), /path|workspace/i);
    await assert.rejects(create({ source: { filePath, cwd: workspace }, captureWorkspaceFile: true }), /path|workspace/i);
  }
  const item = await create({ source: { cwd: workspace, filePath: "valid-name" }, fileMeta: { absolutePath: outside } });
  await assert.rejects(read({ id: item.id, cwd: root, path: outside }), /workspace/i);
  for (const params of [{ path: "relative" }, { path: outside, cwd: "../work" }, { path: workspace }]) {
    await assert.rejects(read(params));
  }
  await assert.rejects(read({ id: "absent", path: outside }));
  assert.equal((await call("health", {})).itemCount, 1);
});

test("enforces the 50 MiB workspace boundary before reading, accepts empty files, rejects malformed base64", async (t) => {
  const { workspace, read, create, blobs, call } = await fixture(t);
  const filePath = path.join(workspace, "limit.bin");
  await writeFile(filePath, "");
  await truncate(filePath, 50 * 1024 * 1024);
  const limit = await create({ source: { filePath }, captureWorkspaceFile: true });
  assert.equal(limit.fileMeta.byteSize, 50 * 1024 * 1024);
  await truncate(filePath, 50 * 1024 * 1024 + 1);
  await assert.rejects(create({ source: { filePath }, captureWorkspaceFile: true }), /50 MiB/);
  await assert.rejects(read({ path: filePath }), /50 MiB/);
  for (const value of ["%%%%", "a", "a===", "YW Jj", false]) {
    await assert.rejects(create({ fileContentBase64: value }));
  }
  await assert.rejects(create({ captureWorkspaceFile: true }));
  await assert.rejects(create({ captureWorkspaceFile: "true" }));
  const empty = await create({ fileContentBase64: "", fileMeta: { fileName: "../../empty.bin" } });
  assert.equal(empty.fileMeta.fileName, "empty.bin");
  assert.equal((await read({ id: empty.id })).contentBase64, "");
  assert.equal((await call("health", {})).itemCount, 2);
  assert.equal((await readdir(blobs)).length, 2);
});

test("verifies stored snapshots and refuses a redirected vault directory", async (t) => {
  const { root, blobs, create, read, restart } = await fixture(t);
  const item = await create({ fileContentBase64: "eA==" });
  const target = path.join(blobs, item.fileMeta.vaultBlobId);
  await writeFile(target, "tampered");
  await assert.rejects(read({ id: item.id }), /integrity/i);
  await rm(blobs, { recursive: true });
  const elsewhere = path.join(root, "other");
  await mkdir(elsewhere);
  await writeFile(path.join(elsewhere, "a".repeat(64)), "keep");
  await symlink(elsewhere, blobs, process.platform === "win32" ? "junction" : "dir");
  await assert.rejects(restart(), /blob directory/i);
  assert.deepEqual(await readdir(elsewhere), ["a".repeat(64)]);
});
