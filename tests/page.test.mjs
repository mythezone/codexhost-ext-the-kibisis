import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setImmediate as turn } from "node:timers/promises";
import { JSDOM } from "jsdom";
import { activate } from "../dist/backend/index.mjs";
import { mount } from "../dist/page/index.mjs";

async function fixture(t, options = {}) {
  const dir = await mkdtemp(path.join(tmpdir(), "folio-page-"));
  const handlers = new Map();
  await activate({ dataDir: dir, handle: (method, handler) => handlers.set(method, handler) });
  const calls = [];
  const rpc = (name, args = {}) => handlers.get("folio/" + name)(args);
  for (const item of options.seed ?? []) await rpc("items/create", item);

  const dom = new JSDOM('<!doctype html><main></main>', { url: "https://host.invalid" });
  const win = dom.window;
  const root = win.document.querySelector("main").attachShadow({ mode: "open" });
  const containers = win.document.createElement("div");
  root.append(containers);
  const controller = new win.AbortController();
  const downloads = [];
  win.URL.createObjectURL = blob => { downloads.push({ blob }); return "blob:folio-test"; };
  win.URL.revokeObjectURL = () => {};
  win.HTMLAnchorElement.prototype.click = function () { downloads.at(-1).name = this.download; };
  const dispose = mount(containers, {
    locale: options.locale || "en", signal: controller.signal, navigate: options.navigate,
    backend: { invoke(method, params) {
      calls.push({ method, params });
      const actual = () => handlers.get(method)(params);
      return options.intercept?.(method, params, actual) ?? actual();
    } },
  });
  t.after(async () => { dispose(); win.close(); await rm(dir, { recursive: true, force: true }); });
  await turn();
  const btn = (label, within = root) => {
    const control = [...within.querySelectorAll("button")].find(node =>
      node.textContent === label || (node.closest(".folio-tabs") && node.firstChild?.textContent === label));
    assert.ok(control, "missing button " + label);
    return control;
  };
  const field = (label, within = root) => {
    const input = [...within.querySelectorAll("label")].find(node => node.firstChild?.textContent === label)
      ?.querySelector("input,select,textarea");
    assert.ok(input, "missing field " + label);
    return input;
  };
  const submit = async () => {
    const form = root.querySelector(".folio-editor");
    const before = calls.length;
    form.dispatchEvent(new win.Event("submit", { cancelable: true }));
    await waitFor(() => !form.isConnected || !!form.querySelector("[role=alert]").textContent);
    assert.equal(form.querySelector("[role=alert]").textContent, "");
    assert.ok(calls.length > before);
    await turn();
  };
  return { win, root, controller, calls, rpc, downloads, dir, btn, field, submit };
}

async function waitFor(check) {
  const deadline = Date.now() + 3000;
  while (!check() && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 5));
  assert.ok(check(), "page did not reach expected state");
}
async function blobText(win, blob) {
  const reader = new win.FileReader();
  return new Promise((resolve, reject) => {
    reader.onload = () => resolve(reader.result);
    reader.onerror = reject;
    reader.readAsText(blob);
  });
}

test("management page creates, filters, edits and deletes a manual to-do without overwriting other clients' changes", async t => {
  const { btn, field, submit, root, win, rpc, calls } = await fixture(t);
  btn("+ New item").click();
  field("Title").value = "Review the server";
  field("Content").value = "<img src=x>\nsecond line";
  field("Manual server command").value = "df -h";
  field("Tags (comma-separated)").value = "server, 备份";
  await submit();
  const { items: [created] } = await rpc("items/list");
  assert.equal(created.command, "df -h");
  assert.deepEqual(created.tags, ["server", "备份"]);
  const row = root.querySelector("article");
  assert.equal(row.querySelector("code").textContent, "df -h");
  assert.equal(row.querySelector("img"), null);
  btn("Edit", row).click();
  await rpc("items/update", { id: created.id, note: "from another device" });
  field("Status").value = "done";
  await submit();
  const change = calls.findLast(call => call.method === "folio/items/update").params;
  assert.deepEqual(change, { id: created.id, status: "done" });
  const { item: edited } = await rpc("items/get", { id: created.id });
  assert.equal(edited.note, "from another device");
  assert.ok(edited.completedAt);
  const filter = root.querySelector(".folio-filters select");
  filter.value = "open";
  filter.dispatchEvent(new win.Event("change"));
  await turn();
  assert.equal(root.querySelector("article"), null);
  filter.value = "done";
  filter.dispatchEvent(new win.Event("change"));
  await turn();
  const query = root.querySelector('input[type="search"]');
  query.value = "wrong query";
  query.dispatchEvent(new win.Event("input"));
  await waitFor(() => root.querySelector(".folio-empty"));
  query.value = "server";
  query.dispatchEvent(new win.Event("input"));
  await waitFor(() => root.querySelector("article"));
  win.confirm = () => false;
  btn("Delete").click();
  await turn();
  assert.equal((await rpc("items/list")).total, 1);
  win.confirm = () => true;
  btn("Delete").click();
  await waitFor(() => !root.querySelector("article"));
  assert.equal((await rpc("stats")).total, 0);
});

test("selection spans pages, exports only selected IDs in both formats and clears on category change", async t => {
  const seed = Array.from({ length: 26 }, (_, i) => ({ kind: "todo", title: "To-do " + i }));
  seed.push({ kind: "read_later", title: "Essay" });
  const { root, btn, calls, win, downloads } = await fixture(t, { seed });
  const first = root.querySelector("article input");
  first.click();
  btn("Next page").click();
  await waitFor(() => root.querySelectorAll("article").length === 1);
  const last = root.querySelector("article input");
  last.click();
  for (const [label, format] of [["Markdown ↓", "markdown"], ["JSON ↓", "json"]]) {
    btn(label).click();
    await turn();
    const { params } = calls.findLast(call => call.method === "folio/export");
    assert.deepEqual(params, { ids: [first.dataset.itemId, last.dataset.itemId], format });
    const file = downloads.at(-1);
    const text = await blobText(win, file.blob);
    if (format === "json") assert.equal(JSON.parse(text).items.length, 2);
    else assert.match(text, /To-do/);
  }
  btn("Read later").click();
  await turn();
  assert.equal(btn("JSON ↓").disabled, true);
  assert.match(root.querySelector("article").textContent, /Essay/);
  assert.match(root.querySelector(".folio-metrics").textContent, /27All items/);
});

test("uses native navigation or the co-installed conversation opener across a Shadow DOM, and surfaces missing navigation", async t => {
  const seed = [{ kind: "bookmark", title: "Source", source: { threadId: "t-source", workspaceTitle: "Lab" } }];
  const opened = [];
  const native = await fixture(t, { seed, navigate: { openThread: async id => opened.push(id) } });
  native.btn("Notes").click();
  await turn();
  native.btn("Open conversation").click();
  await turn();
  assert.deepEqual(opened, ["t-source"]);

  const bridged = await fixture(t, { seed, locale: "zh-CN" });
  bridged.btn("收藏笔记").click();
  await turn();
  const handle = event => {
    assert.ok(event.composedPath().some(n => n.hasAttribute?.("data-folio-page")));
    opened.push(event.detail.threadId);
    event.preventDefault();
    event.detail.open = Promise.resolve();
  };
  bridged.win.document.addEventListener("the-folio:open-thread", handle, { once: true });
  bridged.btn("打开原对话").click();
  await turn();
  assert.deepEqual(opened, ["t-source", "t-source"]);
  bridged.btn("打开原对话").click();
  await turn();
  assert.match(bridged.root.querySelector("[role=alert]").textContent, /t-source/);
});

test("the Files editor captures a Host workspace file and downloads its original bytes", async t => {
  const { root, dir, btn, field, submit, win, downloads, rpc } = await fixture(t);
  await writeFile(path.join(dir, "example.txt"), "档案\n");
  btn("Files").click();
  await turn();
  btn("+ New item").click();
  field("Title").value = "Snapshot";
  const mode = field("File source");
  mode.value = "capture";
  mode.dispatchEvent(new win.Event("change"));
  field("Host workspace directory").value = dir;
  field("Host file path").value = "example.txt";
  await submit();
  const { items: [saved] } = await rpc("items/list", { kind: "file" });
  assert.equal(saved.fileMeta.hasLocalSnapshot, true);
  assert.match(root.querySelector("article").textContent, /Stored snapshot/);
  await writeFile(path.join(dir, "example.txt"), "new");
  btn("Download file").click();
  await waitFor(() => downloads.length);
  assert.equal(downloads[0].name, "example.txt");
  assert.equal(await blobText(win, downloads[0].blob), "档案\n");
  await rpc("items/update", { id: saved.id, kind: "bookmark" });
  btn("Notes").click();
  await turn();
  btn("Download file").click();
  await waitFor(() => downloads.length === 2);
  assert.equal(await blobText(win, downloads[1].blob), "档案\n");
});

test("changing collection ignores an older response, and abort removes the page during a pending load", async t => {
  let resume;
  const stale = new Promise(resolve => { resume = resolve; });
  const { root, btn, controller } = await fixture(t, {
    seed: [{ kind: "bookmark", title: "Current" }],
    intercept: (method, params, actual) => method === "folio/items/list" && params.kind === "todo" ? stale : actual(),
  });
  btn("Notes").click();
  await turn();
  resume({ items: [], total: 0, hasMore: false });
  await turn();
  assert.match(root.querySelector("article").textContent, /Current/);
  btn("To-dos").click();
  controller.abort();
  await turn();
  assert.equal(root.querySelector("[data-folio-page]"), null);
});

test("short byte-limited pages traverse their actual offsets in both directions", async t => {
  const seed = Array.from({ length: 7 }, (_, i) => ({ kind: "todo", title: "Task " + i }));
  const { root, btn, calls } = await fixture(t, {
    seed,
    intercept: async (method, params, actual) => {
      const data = await actual();
      if (method !== "folio/items/list") return data;
      const length = params.offset === 0 ? 2 : params.offset === 2 ? 3 : 2;
      return { items: data.items.slice(0, length), total: data.total, hasMore: params.offset + length < data.total };
    },
  });
  const rows = () => [...root.querySelectorAll("article summary strong")].map(node => node.textContent);
  const first = rows();
  btn("Next page").click();
  await turn();
  const second = rows();
  btn("Next page").click();
  await turn();
  assert.equal(new Set([...first, ...second, ...rows()]).size, 7);
  btn("Previous page").click();
  await turn();
  assert.deepEqual(rows(), second);
  btn("Previous page").click();
  await turn();
  assert.deepEqual(rows(), first);
  assert.deepEqual(calls.filter(call => call.method === "folio/items/list").map(call => call.params.offset), [0, 2, 5, 2, 0]);
});
