import { connectPageNavigation, currentLocale } from "../navigation";
import { mount } from "../page/index";
import { createRightSidebarBridge, type NativeRightSidebarApi } from "./right-sidebar";
import type { FolioItemKind, FolioSourceRef } from "../types";

type CaptureKind = "todo" | "bookmark" | "read_later";
type Session = { id: string; title?: string; cwd?: string | null; workspaceId?: string | null; isBlank?: boolean };
type Mount = { container: HTMLElement; dispose(): void };
interface WebApi {
  signal: AbortSignal;
  assets?: { url(path: string): string };
  backend: { invoke(method: string, params?: unknown): Promise<unknown> };
  session?: { getActive(): Session | null; onChange(f: (session: Session | null) => void): () => void };
  dom: { mount(parent: HTMLElement, position?: "append" | "prepend"): Mount | undefined };
  navigate?: { openThread(id: string): Promise<void> };
  rightSidebar?: NativeRightSidebarApi;
}

const RIGHT_SIDEBAR_TAB_ID = "the-folio";
const conversation = '[data-cx-region="conversation"]';
const transcript = "[data-conversation-content]";
const answer = "[data-selection-answer]";
const selectionPopoverSelector = '[data-selection-actions][data-placement]:not([role="dialog"])';
const excluded =
  "button,textarea,input,[contenteditable=true],[data-code-block-banner],[data-code-block-controls],[data-selection-actions],[hidden],[aria-hidden=true]";
const zh = () => /^zh/i.test(currentLocale());
const label = (en: string, cn: string) => (zh() ? cn : en);

const CAPTURE_ACTIONS: readonly {
  kind: CaptureKind;
  en: string;
  cn: string;
  tipEn: string;
  tipCn: string;
  paths: readonly string[];
}[] = [
  {
    kind: "todo",
    en: "To-do",
    cn: "待办",
    tipEn: "Save selection to The Kibisis · To-do",
    tipCn: "存入神囊 · 待办",
    paths: ["M9 11l3 3L22 4", "M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"],
  },
  {
    kind: "bookmark",
    en: "Bookmark",
    cn: "收藏",
    tipEn: "Save selection to The Kibisis · Bookmark",
    tipCn: "存入神囊 · 收藏笔记",
    paths: ["M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"],
  },
  {
    kind: "read_later",
    en: "Read later",
    cn: "待阅",
    tipEn: "Save selection to The Kibisis · Read later",
    tipCn: "存入神囊 · 长篇待阅",
    paths: ["M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z", "M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"],
  },
];

function createActionIcon(paths: readonly string[]) {
  const svg = document.createElementNS("http://www.w3.org/2000/svg", "svg");
  svg.setAttribute("width", "12");
  svg.setAttribute("height", "12");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("stroke", "currentColor");
  svg.setAttribute("stroke-width", "2");
  svg.setAttribute("stroke-linecap", "round");
  svg.setAttribute("stroke-linejoin", "round");
  svg.setAttribute("aria-hidden", "true");
  for (const d of paths) {
    const path = document.createElementNS("http://www.w3.org/2000/svg", "path");
    path.setAttribute("d", d);
    svg.append(path);
  }
  return svg;
}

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

function parseFolioKind(params: unknown): FolioItemKind | undefined {
  if (!params || typeof params !== "object") return undefined;
  const candidate = (params as { kind?: unknown }).kind;
  if (candidate === "todo" || candidate === "bookmark" || candidate === "read_later" || candidate === "file") {
    return candidate;
  }
  return undefined;
}

function resolveIconUrl(api: WebApi): string | undefined {
  if (typeof api.assets?.url !== "function") return undefined;
  try {
    const url = api.assets.url("assets/icon.png");
    return typeof url === "string" && url.trim() ? url : undefined;
  } catch {
    return undefined;
  }
}

function findSelectionPopover(): HTMLElement | null {
  const nodes = document.querySelectorAll<HTMLElement>(selectionPopoverSelector);
  for (const node of nodes) {
    if (node.querySelector("textarea")) continue;
    if (!node.querySelector("button")) continue;
    return node;
  }
  return null;
}

type Clip = { text: string; shell: boolean; source: FolioSourceRef };

export function activate(api: WebApi) {
  const life = new AbortController();
  const { signal } = life;
  if (api.signal.aborted) return;
  connectPageNavigation({ signal, navigate: api.navigate });

  let popoverHost: HTMLElement | undefined;
  let popoverMount: Mount | undefined;
  let toastMount: Mount | undefined;
  let toastTimer: ReturnType<typeof setTimeout> | undefined;
  let cachedClip: Clip | undefined;
  let saving = false;

  function activeSession(): Session | null {
    if (api.session) return api.session.getActive();
    const id = document.querySelector<HTMLElement>(conversation + " [data-conversation-session]")?.dataset.conversationSession;
    return id ? { id } : null;
  }

  function readSelectionClip(): Clip | undefined {
    const session = activeSession();
    if (!session || session.isBlank) return undefined;
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return undefined;
    const range = selection.getRangeAt(0);
    const el = (node: Node) => (node instanceof Element ? node : node.parentElement);
    const first = el(range.startContainer);
    const last = el(range.endContainer);
    if (!first || !last || !first.closest(conversation) || first.closest(excluded) || last.closest(excluded)) {
      return undefined;
    }
    const area = first.closest(answer + "," + transcript);
    if (!area || !(first.closest(transcript) ?? area).contains(last)) return undefined;
    const text = plainText(range.cloneContents());
    if (!text.trim()) return undefined;
    const pre = first.closest("pre");
    const reply = first.closest(answer);
    const blockId = reply?.contains(last) ? reply.getAttribute("data-selection-answer") || undefined : undefined;
    const source: FolioSourceRef = { threadId: session.id, excerpt: text.slice(0, 280) };
    if (session.title) source.threadTitle = session.title;
    if (session.cwd) source.cwd = session.cwd;
    if (session.workspaceId) source.workspaceId = session.workspaceId;
    if (blockId) source.blockId = blockId;
    return { text, shell: Boolean(pre?.contains(last)) && shellCode(pre), source };
  }

  function captureSelection() {
    const live = readSelectionClip();
    if (live) {
      cachedClip = live;
      return live;
    }
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) {
      cachedClip = undefined;
    }
    return undefined;
  }

  function clearConversationSelection() {
    const selection = document.getSelection();
    if (!selection || !selection.rangeCount) return;
    const anchor = selection.anchorNode;
    const anchorEl = anchor instanceof Element ? anchor : anchor?.parentElement;
    if (anchorEl?.closest(conversation)) {
      selection.removeAllRanges();
    }
  }

  function dismissToast() {
    if (toastTimer !== undefined) {
      clearTimeout(toastTimer);
      toastTimer = undefined;
    }
    toastMount?.dispose();
    toastMount = undefined;
  }

  function showToast(message: string, options: { kind?: CaptureKind; error?: boolean } = {}) {
    if (signal.aborted || !document.body) return;
    dismissToast();
    const mounted = api.dom.mount(document.body, "append");
    if (!mounted) return;
    toastMount = mounted;
    const toast = document.createElement("div");
    toast.className = options.error ? "folio-toast folio-toast-error" : "folio-toast";
    toast.setAttribute("role", options.error ? "alert" : "status");
    const text = document.createElement("span");
    text.textContent = message;
    toast.append(text);
    if (!options.error && options.kind) {
      const targetKind = options.kind;
      const openBtn = document.createElement("button");
      openBtn.type = "button";
      openBtn.className = "folio-toast-action";
      openBtn.textContent = label("View", "查看");
      openBtn.addEventListener("click", () => {
        dismissToast();
        rightSidebarBridge.open({ kind: targetKind });
      }, { signal });
      toast.append(openBtn);
    }
    mounted.container.append(toast);
    toastTimer = setTimeout(dismissToast, options.error ? 4000 : 2800);
  }

  function setGroupBusy(busy: boolean) {
    if (!popoverMount) return;
    for (const btn of popoverMount.container.querySelectorAll<HTMLButtonElement>("button[data-kind]")) {
      btn.disabled = busy;
      if (busy) btn.setAttribute("aria-busy", "true");
      else btn.removeAttribute("aria-busy");
    }
  }

  async function save(kind: CaptureKind) {
    if (saving || signal.aborted) return;
    const session = activeSession();
    const live = readSelectionClip();
    const current = live ?? (cachedClip && cachedClip.source.threadId === session?.id ? cachedClip : undefined);
    if (!current || !session || current.source.threadId !== session.id) return;
    saving = true;
    setGroupBusy(true);
    try {
      await api.backend.invoke("folio/items/create", {
        kind,
        title: current.text.trim().split(/\r?\n/)[0].slice(0, 100),
        content: current.text,
        source: current.source,
        ...(kind === "todo" && current.shell ? { command: current.text } : {}),
      });
      if (signal.aborted) return;
      cachedClip = undefined;
      clearConversationSelection();
      document.defaultView?.dispatchEvent(new CustomEvent("the-folio:items-changed", { detail: { kind } }));
      const actionMeta = CAPTURE_ACTIONS.find(item => item.kind === kind)!;
      showToast(
        label(`Saved to The Kibisis · ${actionMeta.en}`, `已存入神囊 · ${actionMeta.cn}`),
        { kind },
      );
    } catch (error) {
      if (!signal.aborted) {
        showToast(label("Save failed", "保存失败") + " · " + String(error), { error: true });
      }
    } finally {
      saving = false;
      setGroupBusy(false);
    }
  }

  function unmountPopoverActions() {
    popoverMount?.dispose();
    popoverMount = undefined;
    popoverHost = undefined;
  }

  function syncSelectionPopover() {
    if (signal.aborted) return;
    const popover = findSelectionPopover();
    if (!popover) {
      if (popoverMount) unmountPopoverActions();
      return;
    }
    if (popoverHost === popover && popoverMount?.container.isConnected) return;
    unmountPopoverActions();
    captureSelection();
    const mounted = api.dom.mount(popover, "append");
    if (!mounted) return;
    popoverHost = popover;
    popoverMount = mounted;
    mounted.container.className = "folio-selection-group";
    mounted.container.dataset.folioSelectionActions = "";
    mounted.container.setAttribute("role", "group");
    mounted.container.setAttribute("aria-label", label("Save to The Kibisis", "存入神囊"));
    mounted.container.addEventListener("pointerdown", event => {
      event.preventDefault();
    }, { signal });
    mounted.container.addEventListener("mousedown", event => {
      event.preventDefault();
    }, { signal });
    for (const action of CAPTURE_ACTIONS) {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = "folio-selection-action";
      btn.dataset.kind = action.kind;
      btn.title = label(action.tipEn, action.tipCn);
      btn.setAttribute("aria-label", btn.title);
      btn.disabled = saving;
      const text = document.createElement("span");
      text.textContent = label(action.en, action.cn);
      btn.append(createActionIcon(action.paths), text);
      btn.addEventListener("click", () => void save(action.kind), { signal });
      mounted.container.append(btn);
    }
  }

  let syncFrame: number | undefined;
  function schedulePopoverSync() {
    if (signal.aborted) return;
    syncSelectionPopover();
    if (typeof requestAnimationFrame === "function" && syncFrame === undefined) {
      syncFrame = requestAnimationFrame(() => {
        syncFrame = undefined;
        syncSelectionPopover();
      });
    }
  }

  const rightSidebarBridge = createRightSidebarBridge({
    id: RIGHT_SIDEBAR_TAB_ID,
    classPrefix: "folio",
    title: { en: "The Kibisis", "zh-CN": "神囊" },
    description: {
      en: "To-dos, bookmarked notes, long reads, and files from conversations",
      "zh-CN": "整理对话中的待办、收藏笔记、长篇待阅与文件",
    },
    iconUrl: resolveIconUrl(api),
    signal,
    locale: currentLocale,
    dom: api.dom,
    rightSidebar: api.rightSidebar,
    render(container, ctx) {
      const initialKind = parseFolioKind(ctx.params);
      const unmount = mount(container, {
        locale: currentLocale(),
        signal: ctx.signal,
        surface: "sidebar",
        ...(initialKind ? { initialKind } : {}),
        assets: api.assets ? { url: async path => api.assets!.url(path) } : undefined,
        backend: api.backend as { invoke(method: string, params?: Record<string, unknown>): Promise<unknown> },
        navigate: api.navigate,
      });
      const offParams = ctx.onParamsChange(nextParams => {
        const nextKind = parseFolioKind(nextParams);
        if (nextKind) {
          container.dispatchEvent(new CustomEvent("the-folio:select-kind", { detail: { kind: nextKind } }));
        }
      });
      return () => {
        offParams();
        unmount();
      };
    },
  });

  document.addEventListener("selectionchange", () => {
    captureSelection();
    schedulePopoverSync();
  }, { signal });
  document.addEventListener("pointerup", () => {
    captureSelection();
    schedulePopoverSync();
  }, { signal });

  const offSession = api.session?.onChange(() => {
    cachedClip = undefined;
    syncSelectionPopover();
  });

  const observer = new MutationObserver(() => {
    syncSelectionPopover();
  });
  if (document.body) {
    observer.observe(document.body, { childList: true });
  }
  syncSelectionPopover();

  function dispose() {
    if (signal.aborted) return;
    life.abort();
    if (syncFrame !== undefined && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(syncFrame);
      syncFrame = undefined;
    }
    observer.disconnect();
    offSession?.();
    rightSidebarBridge.dispose();
    unmountPopoverActions();
    dismissToast();
    api.signal.removeEventListener("abort", dispose);
  }
  api.signal.addEventListener("abort", dispose, { once: true });
  return dispose;
}
