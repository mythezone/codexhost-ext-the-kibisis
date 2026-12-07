import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { Script } from "node:vm";
import { test } from "node:test";
import { JSDOM } from "jsdom";
import { activate } from "../dist/web/index.mjs";

test("release ZIP contains exactly the declared Host v2 package, with the built bytes", () => {
  const m = JSON.parse(readFileSync("manifest.json"));
  const archive = "dist-release/the-folio.zip";
  assert.equal(m.manifestVersion, 2);
  assert.equal(m.version, "0.3.0");
  assert.deepEqual(m.name, {en: "The Kibisis", "zh-CN": "神囊"});
  assert.deepEqual(m.page.title, m.name);
  assert.equal(m.id, "the-folio");
  assert.equal(m.author, "mythezone");
  assert.deepEqual(m.categories, ["workflow", "tools"]);
  const entries = ["manifest.json", m.icon, ...m.screenshots, m.backend.entry, m.desktop.script, m.desktop.style,
    m.web.entry, m.web.style, m.page.entry, m.page.style];
  assert.deepEqual(execFileSync("unzip", ["-Z1", archive], {encoding:"utf8"}).trim().split("\n").sort(), entries.sort());
  for (const member of entries) {
    const bytes = execFileSync("unzip", ["-p", archive, member]);
    assert.ok(bytes.equals(readFileSync("dist/" + member)), member + " differs from the ZIP");
    if (/\.m?js$/.test(member)) assert.doesNotMatch(bytes.toString(), /\beval\s*\(|new\s+Function\s*\(|\bimport\s*\(\s*['"]https?:/);
  }
  const icon = readFileSync("dist/" + m.icon);
  assert.ok(icon.length <= 128 * 1024);
  assert.equal(icon.subarray(0, 8).toString("hex"), "89504e470d0a1a0a");
  for (const screenshot of m.screenshots) {
    const image = readFileSync("dist/" + screenshot);
    assert.ok(image.length <= 512 * 1024);
    assert.equal(image.toString("ascii", 8, 12), "WEBP");
  }
  assert.ok(readFileSync("dist/" + m.backend.entry).length <= 2 * 1024 * 1024);
  const tokens = [...readFileSync("dist/" + m.page.style, "utf8").matchAll(/var\((--[\w-]+)/g)].map(m => m[1]);
  assert.deepEqual(new Set(tokens), new Set(["bg","surface","text","text-muted","border","accent","danger","radius"].map(k => "--cx-page-" + k)));
});

const tick = () => new Promise(resolve => setImmediate(resolve));

test("Web integrates into selection actions without bottom bar and registers right-sidebar tab", async t => {
  const dom = new JSDOM(`<html lang="zh-CN"><body><main data-cx-region="conversation"><div data-conversation-content>
    <div data-selection-answer="reply1"><p>Check the service.</p><div class="md-code-block"><div data-code-block-banner><div><span>bash</span></div><button>Copy</button></div><pre><code>uptime\n  date</code></pre></div><p>Review notes.</p></div></div></main></body></html>`);
  const win = dom.window, doc = win.document;
  for (const key of ["document","Element","MutationObserver","AbortController","CustomEvent"]) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { value: win[key], configurable: true });
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  t.after(() => win.close());
  let current = { id: "thread1", title: "Operations", workspaceId: "lab", cwd: "/workspace" };
  let sessionChanged, unregistered = false, rightTabUnregistered = false;
  let registeredTab, openedTab, paramsListener;
  const calls = [], jumps = [];
  const stop = new win.AbortController();
  const api = {
    signal: stop.signal,
    assets: { url: path => `/api/extensions/assets/the-folio/act/dig/${path}` },
    session: { getActive: () => current, onChange: cb => { sessionChanged = cb; return () => unregistered = true; } },
    dom: { mount: parent => { const container = doc.createElement("div"); parent.append(container); return { container, dispose: () => container.remove() }; } },
    backend: {
      invoke: async (method, params) => {
        calls.push([method, params]);
        if (method === "folio/items/list") return { items: [], total: 0, hasMore: false };
        if (method === "folio/stats") {
          return {
            total: 0, byKind: { todo: 0, bookmark: 0, read_later: 0, file: 0 },
            openTodos: 0, completedTodos: 0, unreadReadLater: 0, readingReadLater: 0,
            totalFileBytes: 0, byWorkspace: [], recentActivityCount7d: 0,
          };
        }
        return { item: { id: "id" } };
      },
    },
    navigate: { openThread: async id => { jumps.push(id); } },
    rightSidebar: {
      registerTab: tab => {
        registeredTab = tab;
        return () => { rightTabUnregistered = true; };
      },
      openTab: (id, options) => {
        openedTab = { id, options };
        return true;
      },
      toggleTab: () => true,
    },
  };
  activate(api);

  // Bottom conversation capture bar is gone.
  assert.equal(doc.querySelector(".folio-capture"), null);
  assert.equal(doc.querySelector('[data-cx-region="conversation"] [data-folio-selection-actions]'), null);

  // Right sidebar tab is registered with icon, guide entry, and strip pin.
  assert.equal(registeredTab.id, "the-folio");
  assert.equal(registeredTab.title["zh-CN"], "神囊");
  assert.equal(registeredTab.showInGuide, true);
  assert.equal(registeredTab.pinInStrip, true);
  assert.equal(registeredTab.icon, "/api/extensions/assets/the-folio/act/dig/assets/icon.png");

  // Mount right sidebar tab and verify params navigation and live refresh.
  const sideHost = doc.createElement("aside");
  doc.body.append(sideHost);
  const sideStop = new win.AbortController();
  const unmountSide = registeredTab.render(sideHost, {
    signal: sideStop.signal,
    tabId: "tab-1",
    sessionId: "thread1",
    session: current,
    params: { kind: "bookmark" },
    onParamsChange: cb => { paramsListener = cb; return () => { paramsListener = undefined; }; },
    setTitle: () => {},
    close: () => {},
  });
  await tick();
  assert.equal(sideHost.querySelector('[data-folio-page]')?.dataset.folioSurface, "sidebar");
  assert.equal(calls.find(c => c[0] === "folio/items/list")[1].kind, "bookmark");
  paramsListener({ kind: "read_later" });
  await tick();
  assert.equal(calls.findLast(c => c[0] === "folio/items/list")[1].kind, "read_later");

  // Selection popover appears with native buttons; Folio appends side-by-side actions without replacing them.
  const popover = doc.createElement("div");
  popover.setAttribute("data-selection-actions", "");
  popover.setAttribute("data-placement", "above");
  popover.innerHTML = `<button type="button" data-native="add">添加到对话</button><button type="button" data-native="comment">添加批注</button>`;
  doc.body.append(popover);
  await tick();
  assert.equal(popover.querySelectorAll("button[data-native]").length, 2);
  assert.deepEqual(
    [...popover.querySelectorAll("[data-folio-selection-actions] button")].map(b => b.dataset.kind),
    ["todo", "bookmark", "read_later"],
  );

  // Comment dialog also carries data-selection-actions, and must NOT receive Folio buttons.
  const commentCard = doc.createElement("div");
  commentCard.setAttribute("data-selection-actions", "");
  commentCard.setAttribute("data-placement", "above");
  commentCard.setAttribute("role", "dialog");
  commentCard.innerHTML = `<textarea></textarea><button type="button">提交</button>`;
  doc.body.append(commentCard);
  await tick();
  assert.equal(commentCard.querySelector("[data-folio-selection-actions]"), null);
  commentCard.remove();

  // Select shell code text and save as To-do.
  const codeNode = doc.querySelector("pre code").firstChild;
  const codeRange = doc.createRange();
  codeRange.setStart(codeNode, 0);
  codeRange.setEnd(codeNode, codeNode.textContent.length);
  doc.getSelection().removeAllRanges();
  doc.getSelection().addRange(codeRange);
  doc.dispatchEvent(new win.Event("selectionchange"));
  popover.querySelector('[data-kind="todo"]').click();
  await tick();
  assert.deepEqual(calls.find(c => c[0] === "folio/items/create"), ["folio/items/create", {
    kind: "todo", title: "uptime", content: "uptime\n  date", command: "uptime\n  date",
    source: { threadId: "thread1", threadTitle: "Operations", cwd: "/workspace", workspaceId: "lab", blockId: "reply1", excerpt: "uptime\n  date" },
  }]);
  // Toast appears with "查看" button that opens the right sidebar to that collection.
  const toastBtn = doc.querySelector(".folio-toast-action");
  assert.ok(toastBtn);
  toastBtn.click();
  assert.deepEqual(openedTab, { id: "the-folio", options: { params: { kind: "todo" } } });

  // Select prose text and save as Bookmark.
  const text = doc.querySelector("p").firstChild;
  const proseRange = doc.createRange();
  proseRange.setStart(text, 10);
  proseRange.setEnd(text, 17);
  doc.getSelection().removeAllRanges();
  doc.getSelection().addRange(proseRange);
  doc.dispatchEvent(new win.Event("selectionchange"));
  popover.querySelector('[data-kind="bookmark"]').click();
  await tick();
  const lastCreate = calls.findLast(c => c[0] === "folio/items/create");
  assert.equal(lastCreate[1].kind, "bookmark");
  assert.equal(lastCreate[1].content, "service");
  assert.equal(lastCreate[1].command, undefined);
  assert.equal(lastCreate[1].source.blockId, "reply1");

  // Page navigation event bridge still works.
  const page = doc.createElement("section"); page.dataset.folioPage = ""; doc.body.append(page);
  const jump = () => new win.CustomEvent("the-folio:open-thread", { bubbles: true, composed: true, cancelable: true, detail: { threadId: "thread1" } });
  assert.equal(page.dispatchEvent(jump()), false);
  assert.equal(doc.body.dispatchEvent(jump()), true);
  assert.deepEqual(jumps, ["thread1"]);

  // Session switch clears cached clip.
  current = { ...current, id: "next" };
  sessionChanged(current);
  unmountSide();
  stop.abort();
  assert.equal(popover.querySelector("[data-folio-selection-actions]"), null);
  assert.equal(page.dispatchEvent(jump()), true);
  assert.equal(unregistered, true);
  assert.equal(rightTabUnregistered, true);
  popover.remove();
});

test("classic Desktop entry registers synchronously and its sidebar reuses the management page", async () => {
  const dom = new JSDOM('<html lang="en"><body><aside data-app-action-sidebar-scroll></aside></body></html>',
    {runScripts:"outside-only"});
  const win = dom.window, doc = win.document;
  let extension;
  win.define = def => extension = def;
  new Script(readFileSync("dist/desktop/index.js","utf8")).runInContext(dom.getInternalVMContext());
  const stop = new win.AbortController();
  win.HTMLDialogElement.prototype.showModal = function () {this.open=true;};
  win.HTMLDialogElement.prototype.close = function () {this.open=false;this.dispatchEvent(new win.Event("close"));};
  const iconUrl = "data:image/png;base64," + readFileSync("dist/assets/icon.png").toString("base64");
  const api = { signal:stop.signal, dom:{mount:(node,parent,pos="append") => parent[pos](node)},
    assets:{readDataUrl:async path=>{assert.equal(path,"assets/icon.png");return {dataUrl:iconUrl};}},
    backend:{invoke:async method=>method === "folio/items/list" ? {items:[],total:0,hasMore:false} : {
      total:0,byKind:{todo:0,bookmark:0,read_later:0,file:0},openTodos:0,completedTodos:0,
      unreadReadLater:0,readingReadLater:0,totalFileBytes:0,byWorkspace:[],recentActivityCount7d:0}},
    navigate:{openThread:async()=>{}} };
  const dispose = extension.activate(api);
  doc.querySelector("aside button").click();
  await tick();
  assert.equal(doc.querySelector("dialog[open] h1").textContent, "The Kibisis");
  assert.ok(doc.querySelector("dialog .folio-brand-icon")?.src === iconUrl);
  assert.equal(doc.querySelectorAll("dialog nav button").length, 4);
  doc.querySelector(".folio-dialog-close").click();
  assert.equal(doc.querySelector("[data-folio-page]"),null);
  doc.querySelector("aside").replaceChildren();
  await tick();
  assert.equal(doc.querySelectorAll(".folio-shortcut").length,1);
  stop.abort(); dispose();
  assert.equal(doc.querySelector("dialog,.folio-shortcut"),null);
  dom.window.close();
});
