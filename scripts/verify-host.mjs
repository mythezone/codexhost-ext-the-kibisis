import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { access, mkdir, mkdtemp, readFile, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { pathToFileURL } from "node:url";
import { promisify } from "node:util";

const repoArg = process.argv[2] ?? process.env.CODEXHOST_REPO;
assert.ok(repoArg, "Pass a built CodexHost checkout as an argument or set CODEXHOST_REPO");
const repo = path.resolve(repoArg);
const launcher = path.join(repo, "target/debug", process.platform === "win32" ? "codexhost.exe" : "codexhost");
const runtime = path.join(repo, "packages/host-runtime/dist/main.js");
await Promise.all([access(launcher), access(runtime)]);
const { discoverHostClientChannel, HostClientChannel } = await import(
  pathToFileURL(path.join(repo, "packages/desktop-control/dist/index.js")).href
);
const zip = await readFile(new URL("../dist-release/the-folio.zip", import.meta.url));
const exec = promisify(execFile);
const root = await mkdtemp(path.join(await realpath(tmpdir()), "folio-host-"));
const data = path.join(root, "data"), directory = path.join(data, "client-hosts");
const codex = path.join(root, "codex"), plugins = path.join(root, "plugins");
const args = ["--data", data, "--node", process.execPath, "--host-runtime", runtime,
  "--plugins", plugins, "--codex-home", codex, "--stock-codex", process.execPath];
const env = {
  PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, HOME: root, USERPROFILE: root,
  LOCALAPPDATA: path.join(root, "local"), TEMP: root, TMP: root,
  CODEXHOST_EXTERNAL_CLIENT_PORT: "off", DO_NOT_TRACK: "1",
  CODEXHOST_TELEMETRY: "0", CODEXHOST_DESKTOP_EXTENSIONS_STATS_URL: "off",
};
const launch = action => exec(launcher, ["host", action, ...args], { env, timeout: 45000 });
const clients = [];
const id = "the-folio", prefix = "codexhost/extensions/";
const invoke = async (client, method, params = {}) =>
  (await client.request(prefix + "backend/invoke", { id, method: "folio/" + method, params })).result;
let endpoint;
async function backendPids() {
  // The reference Host forks its Node backend with this command-line flag.
  try {
    const result = await exec("pgrep", ["-P", String(endpoint.pid), "-f", "max-old-space-size=128"]);
    return result.stdout.trim().split(/\s+/).map(Number);
  } catch (error) {
    if (error.code === 1) return [];
    throw error;
  }
}
async function setEnabled(client, enabled) {
  const { configuration } = await client.request(prefix + "list", {});
  const answer = await client.request(prefix + (enabled ? "enable" : "disable"), {
    id, expectedRevision: configuration.revision,
  });
  assert.equal(answer.state, "saved");
}
const inspectPids = process.platform !== "win32";
try {
  await Promise.all([mkdir(codex), mkdir(plugins)]);
  await launch("ensure");
  endpoint = await discoverHostClientChannel(directory);
  assert.equal(endpoint?.owner, "service");
  const a = new HostClientChannel(directory, endpoint), b = new HostClientChannel(directory, endpoint);
  clients.push(a, b);
  await Promise.all(clients.map(client => client.start()));
  if (inspectPids) assert.deepEqual(await backendPids(), []);
  const installed = await a.request(prefix + "install", { source: { type: "zip", base64: zip.toString("base64") } });
  assert.equal(installed.manifest.id, id);
  assert.equal(installed.manifest.manifestVersion, 2);
  for (const target of ["desktop", "web", "page", "backend"]) assert.ok(installed.manifest[target]);
  await setEnabled(a, true);
  const health = await invoke(a, "health");
  assert.deepEqual(health, {
    ok: true, extensionId: id, version: "0.2.0", protocolVersion: 1,
    dataDir: path.join(data, "host-extension-data", id), itemCount: 0,
  });
  const pids = inspectPids ? await backendPids() : [];
  if (inspectPids) assert.equal(pids.length, 1);
  const { item: todo } = await invoke(a, "items/create", {
    kind: "todo", title: "Review server state", command: "uptime",
    source: { workspaceId: "qa", workspaceTitle: "QA", threadId: "test-thread" },
  });
  assert.deepEqual((await invoke(b, "items/list", { threadId: "test-thread" })).items, [todo]);
  const { item: done } = await invoke(b, "items/update", { id: todo.id, status: "done" });
  assert.ok(done.completedAt);
  const bytes = Buffer.from("snapshot 文件\n");
  await writeFile(path.join(root, "notes.txt"), bytes);
  const { item: file } = await invoke(b, "items/create", {
    kind: "file", title: "Notes", captureWorkspaceFile: true, source: { cwd: root, filePath: "notes.txt" },
  });
  await rm(path.join(root, "notes.txt"));
  const download = await invoke(a, "files/read", { id: file.id });
  assert.equal(download.contentBase64, bytes.toString("base64"));
  assert.equal(download.sha256, createHash("sha256").update(bytes).digest("hex"));
  const stats = await invoke(a, "stats");
  assert.equal(stats.completedTodos, 1);
  assert.equal(stats.totalFileBytes, bytes.length);
  assert.deepEqual(stats.byKind, { todo: 1, bookmark: 0, read_later: 0, file: 1 });
  const exported = await invoke(b, "export", { ids: [todo.id, file.id], format: "json" });
  assert.equal(exported.itemCount, 2);
  assert.deepEqual(new Set(JSON.parse(exported.content).items.map(item => item.id)), new Set([todo.id, file.id]));
  if (inspectPids) assert.deepEqual(await backendPids(), pids);
  await setEnabled(a, false);
  await assert.rejects(invoke(b, "health"));
  if (inspectPids) assert.deepEqual(await backendPids(), []);
  await setEnabled(b, true);
  const newPids = inspectPids ? await backendPids() : [];
  if (inspectPids) {
    assert.equal(newPids.length, 1);
    assert.notEqual(newPids[0], pids[0]);
  }
  assert.deepEqual((await invoke(a, "items/get", { id: todo.id })).item, done);
  assert.deepEqual(await invoke(b, "files/read", { id: file.id }), download);
  const deleted = await invoke(b, "items/delete", { ids: [file.id, todo.id] });
  assert.deepEqual(new Set(deleted.deletedIds), new Set([file.id, todo.id]));
  assert.equal((await invoke(a, "health")).itemCount, 0);
  await assert.rejects(access(path.join(health.dataDir, "blobs", file.fileMeta.vaultBlobId)), { code: "ENOENT" });
  await setEnabled(a, false);
  if (inspectPids) assert.deepEqual(await backendPids(), []);
  console.log(JSON.stringify({ sha256: createHash("sha256").update(zip).digest("hex"),
    hostPid: endpoint.pid, port: endpoint.port, clients: clients.length, folioMethods: 9,
    ...(inspectPids && { backendPid: pids[0], restartedBackendPid: newPids[0] }) }));
} finally {
  for (const client of clients) client.close();
  await launch("stop");
  for (let i = 0; i < 200 && (await discoverHostClientChannel(directory)); i++) await delay(50);
  assert.equal(await discoverHostClientChannel(directory), null, "Isolated Host still running in " + root);
  await rm(root, { recursive: true, force: true });
}
