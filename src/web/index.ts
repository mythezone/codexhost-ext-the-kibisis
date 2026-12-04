import { connectPageNavigation, currentLocale } from "../navigation";
import type { FolioSourceRef } from "../types";

type Kind = "todo" | "bookmark" | "read_later";
type Session = { id: string; title?: string; cwd?: string | null; workspaceId?: string | null; isBlank?: boolean };
type Mount = { container: HTMLElement; dispose(): void };
interface WebApi {
  signal: AbortSignal;
  backend: { invoke(method: string, params: unknown): Promise<unknown> };
  session?: { getActive(): Session | null; onChange(f: (session: Session | null) => void): () => void };
  dom: { mount(parent: HTMLElement): Mount | undefined };
  navigate?: { openThread(id: string): Promise<void> };
}

const conversation = '[data-cx-region="conversation"]';
const transcript = "[data-conversation-content]";
const answer = "[data-selection-answer]";
const excluded = "button,textarea,input,[contenteditable=true],[data-code-block-banner],[data-code-block-controls],[data-selection-actions],[hidden],[aria-hidden=true]";
const zh = () => /^zh/i.test(currentLocale());
const label = (en: string, cn: string) => zh() ? cn : en;

function plainText(node: Node) {
  const copy = document.createElement("div");
  copy.append(node.cloneNode(true));
  copy.querySelectorAll(excluded).forEach(el => el.remove());
  copy.querySelectorAll("br").forEach(el => el.replaceWith("\n"));
  copy.querySelectorAll("p,pre,li,blockquote,h1,h2,h3,h4,h5,h6").forEach(el => el.after("\n"));
  return copy.textContent?.replace(/^\n+|\n+$/g, "") ?? "";
}

function shellCode(pre: Element | null) {
  const cls = pre?.querySelector("code")?.className || "";
  const banner = pre?.closest(".md-code-block")?.querySelector("[data-code-block-banner]");
  const heading = banner?.firstElementChild;
  const language = cls.match(/language-([\w-]+)/)?.[1] ?? (heading?.firstElementChild ?? heading)?.textContent?.trim();
  return /^(?:sh|bash|shell|zsh|fish|ksh)$/i.test(language || "");
}

type Clip = { text: string; shell: boolean; source: FolioSourceRef; type: string };
export function activate(api: WebApi) {
  const life = new AbortController();
  const { signal } = life;
  if (api.signal.aborted) return;
  connectPageNavigation({ signal, navigate: api.navigate });
  let host: Mount | undefined;
  let clip: Clip | undefined;
  let sessionId: string | undefined;
  let saving = false;
  function activeSession(): Session | null {
    if (api.session) return api.session.getActive();
    const id = document.querySelector<HTMLElement>(conversation + " [data-conversation-session]")?.dataset.conversationSession;
    return id ? { id } : null;
  }
  const menu = document.createElement("details");
  menu.className = "folio-capture";
  const trigger = document.createElement("summary");
  const actions = document.createElement("div");
  const preview = document.createElement("span");
  preview.className = "folio-capture-preview";
  const status = document.createElement("span");
  status.setAttribute("role", "status");
  actions.append(preview);
  menu.append(trigger, actions, status);

  function updateButtons() {
    for (const button of actions.querySelectorAll("button")) button.disabled = saving || !clip;
  }
  function reset() {
    clip = undefined;
    menu.open = false;
    status.textContent = "";
    trigger.textContent = label("Save to The Kibisis", "存入神囊");
    preview.textContent = label("Select text or click a reply or code block.", "划选原文，或点选一段回复或代码块。");
    updateButtons();
  }
  function choose(node: Node, text: string, type: string, shell: boolean, block?: string) {
    const session = activeSession();
    if (!session || session.isBlank || !text.trim() || !host?.container.parentElement?.contains(node)) return;
    const source: FolioSourceRef = { threadId: session.id, excerpt: text.slice(0, 280) };
    if (session.title) source.threadTitle = session.title;
    if (session.cwd) source.cwd = session.cwd;
    if (session.workspaceId) source.workspaceId = session.workspaceId;
    if (block) source.blockId = block;
    clip = { text, type, source, shell };
    trigger.textContent = label("Save to The Kibisis", "存入神囊") + " · " + type;
    preview.textContent = text.trim().slice(0, 100);
    status.textContent = "";
    updateButtons();
  }
  function pickElement(el: Element) {
    const reply = el.closest(answer);
    if (!reply || el.closest(excluded) || !reply.closest(conversation)) return;
    const pre = el.closest("pre");
    const text = pre ? (pre.querySelector("code") ?? pre).textContent ?? "" : plainText(reply);
    choose(el, text, pre ? label("Code block", "代码块") : label("Reply", "回复"),
      shellCode(pre), reply.getAttribute("data-selection-answer") || undefined);
  }
  function captureSelection() {
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return false;
    const range = selection.getRangeAt(0);
    const el = (node: Node) => node instanceof Element ? node : node.parentElement;
    const first = el(range.startContainer), last = el(range.endContainer);
    if (!first || !last || !first.closest(conversation) || first.closest(excluded) || last.closest(excluded)) return false;
    const area = first.closest(answer + "," + transcript);
    if (!area || !(first.closest(transcript) ?? area).contains(last) || menu.contains(first) || menu.contains(last)) return false;
    const pre = first.closest("pre");
    const reply = first.closest(answer);
    const fragment = plainText(range.cloneContents());
    if (!fragment.trim()) return false;
    choose(first, fragment, label("Selection", "选中文字"), Boolean(pre?.contains(last)) && shellCode(pre),
      reply?.contains(last) ? reply.getAttribute("data-selection-answer") || undefined : undefined);
    return true;
  }

  for (const [kind, en, cn] of [
    ["todo", "To-do", "待办"], ["bookmark", "Bookmark", "收藏笔记"], ["read_later", "Read later", "待阅"]
  ] as const) {
    const button = document.createElement("button");
    button.type = "button";
    button.textContent = label(en, cn);
    button.dataset.kind = kind;
    button.addEventListener("click", () => void save(kind), { signal });
    actions.append(button);
  }

  async function save(kind: Kind) {
    if (saving || !clip || clip.source.threadId !== activeSession()?.id) return;
    saving = true;
    const current = clip;
    updateButtons();
    try {
      await api.backend.invoke("folio/items/create", {
        kind, title: current.text.trim().split(/\r?\n/)[0].slice(0, 100),
        content: current.text, source: current.source,
        ...(kind === "todo" && current.shell ? { command: current.text } : {})
      });
      if (!signal.aborted && clip === current) {
        reset();
        trigger.textContent = label("Saved to The Kibisis", "已存入神囊");
        status.textContent = trigger.textContent;
      }
    } catch (error) {
      if (!signal.aborted && clip === current) status.textContent = label("Save failed", "保存失败") + " · " + String(error);
    } finally {
      saving = false;
      updateButtons();
    }
  }

  trigger.addEventListener("click", () => {
    if (!clip) {
      const replies = host?.container.parentElement?.querySelectorAll(answer);
      if (replies?.length) pickElement(replies[replies.length - 1]);
    }
  }, { signal });
  document.addEventListener("selectionchange", () => {
    if (captureSelection()) menu.open = true;
  }, { signal });
  document.addEventListener("click", event => {
    if (!(event.target instanceof Element) || menu.contains(event.target) || captureSelection()) return;
    if (event.target.closest(answer)) pickElement(event.target);
  }, { signal });

  function sync() {
    const session = activeSession();
    const region = session && !session.isBlank ? document.querySelector<HTMLElement>(conversation) : null;
    if (session?.id !== sessionId || host?.container.parentElement !== region) {
      sessionId = session?.id;
      reset();
    }
    if (host?.container.parentElement === region && host?.container.isConnected) return;
    host?.dispose();
    host = region ? api.dom.mount(region) : undefined;
    if (host) host.container.append(menu);
  }
  reset();
  sync();
  const offSession = api.session?.onChange(sync);
  const observer = new MutationObserver(() => {
    // The Web shell can replace its main region without changing the active thread.
    if (!api.session || !host?.container.isConnected || !host.container.parentElement?.matches(conversation)) sync();
  });
  observer.observe(document.body, { childList: true, subtree: true, attributeFilter: ["data-conversation-session"] });
  function dispose() {
    if (signal.aborted) return;
    life.abort();
    observer.disconnect();
    offSession?.();
    host?.dispose();
    api.signal.removeEventListener("abort", dispose);
  }
  api.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
