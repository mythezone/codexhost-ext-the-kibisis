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
  assert.equal(m.version, "0.2.0");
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

test("Web captures reply, shell code, selected text and provenance, and detaches on navigation/unload", async t => {
  const dom = new JSDOM(`<html lang="en"><body><main data-cx-region="conversation"><div data-conversation-content>
    <div data-selection-answer="reply1"><p>Check the service.</p><div class="md-code-block"><div data-code-block-banner><div><span>bash</span></div><button>Copy</button></div><pre><code>uptime\n  date</code></pre></div><p>Review notes.</p></div></div></main></body></html>`);
  const win = dom.window, doc = win.document;
  for (const key of ["document","Element","MutationObserver","AbortController"]) {
    const old = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis,key,{value:win[key],configurable:true});
    t.after(() => old ? Object.defineProperty(globalThis, key, old) : delete globalThis[key]);
  }
  t.after(() => win.close());
  let current = { id:"thread1", title:"Operations", workspaceId:"lab", cwd:"/workspace" };
  let sessionChanged, unregistered = false;
  const calls = [], jumps = [];
  const stop = new win.AbortController();
  const api = {
    signal: stop.signal,
    session: {getActive:() => current, onChange:cb => { sessionChanged = cb; return () => unregistered = true; }},
    dom: {mount:parent => { const container=doc.createElement("div"); parent.append(container); return {container,dispose:()=>container.remove()}; }},
    backend: {invoke:async (method,params) => {calls.push([method,params]); return {item:{id:"id"}};}},
    navigate:{openThread:async id=>{jumps.push(id);}}
  };
  activate(api);
  const menu = doc.querySelector(".folio-capture");
  const clip = async kind => { menu.querySelector('[data-kind="' + kind + '"]').click(); await tick(); };
  doc.querySelector("pre code").click();
  await clip("todo");
  assert.deepEqual(calls[0], ["folio/items/create", {
    kind:"todo",title:"uptime",content:"uptime\n  date",command:"uptime\n  date",
    source:{threadId:"thread1",threadTitle:"Operations",cwd:"/workspace",workspaceId:"lab",blockId:"reply1",excerpt:"uptime\n  date"}
  }]);
  doc.querySelector("p").click();
  await clip("read_later");
  assert.match(calls[1][1].content,/Check the service\.\nuptime\n  date\nReview notes\./);
  assert.doesNotMatch(calls[1][1].content,/Copy|bash/);
  assert.equal(calls[1][1].command, undefined);
  const range = doc.createRange(), text = doc.querySelector("p").firstChild;
  range.setStart(text, 10); range.setEnd(text, 17);
  doc.getSelection().addRange(range);
  doc.dispatchEvent(new win.Event("selectionchange"));
  assert.equal(menu.open, true);
  await clip("bookmark");
  assert.equal(calls[2][1].content, "service");
  assert.equal(calls[2][1].source.blockId, "reply1");
  doc.getSelection().removeAllRanges();
  doc.querySelector("pre").click();
  current = {...current,id:"next"};
  sessionChanged(current);
  await clip("todo");
  assert.equal(calls.length, 3);
  const page = doc.createElement("section"); page.dataset.folioPage = ""; doc.body.append(page);
  const jump = () => new win.CustomEvent("the-folio:open-thread",{bubbles:true,composed:true,cancelable:true,detail:{threadId:"thread1"}});
  assert.equal(page.dispatchEvent(jump()),false);
  assert.equal(doc.body.dispatchEvent(jump()),true);
  assert.deepEqual(jumps,["thread1"]);
  current = null; sessionChanged(current);
  assert.equal(menu.isConnected, false);
  stop.abort();
  assert.equal(page.dispatchEvent(jump()),true);
  assert.equal(unregistered, true);

  // Older Web bundles publish the thread on the transcript without a session API.
  const oldHost = new win.AbortController();
  doc.querySelector("[data-conversation-content]").dataset.conversationSession = "legacy";
  activate({...api, signal:oldHost.signal, session:undefined});
  doc.querySelector("p").click();
  doc.querySelector(".folio-capture [data-kind=bookmark]").click();
  await tick();
  assert.equal(calls.at(-1)[1].source.threadId, "legacy");
  oldHost.abort();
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
