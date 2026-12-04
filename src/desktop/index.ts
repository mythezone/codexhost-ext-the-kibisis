import { mount } from "../page/index";
import { connectPageNavigation, currentLocale } from "../navigation";

interface DesktopApi {
  signal: AbortSignal;
  dom: { mount(node: Element, parent: Element, position?: "append" | "prepend"): void };
  assets?: { readDataUrl(path: string): Promise<{ dataUrl: string }> };
  backend: { invoke(method: string, params?: Record<string, unknown>): Promise<unknown> };
  navigate: { openThread(id: string): Promise<void> };
}
declare const define: (extension: { activate(api: DesktopApi): () => void }) => void;

define({
  activate(api) {
    const life = new AbortController();
    const signal = life.signal;
    connectPageNavigation({ signal, navigate: api.navigate });
    const cn = /^zh/i.test(currentLocale());
    const shortcut = document.createElement("button");
    shortcut.type = "button";
    shortcut.className = "folio-shortcut";
    shortcut.textContent = cn ? "神囊" : "The Kibisis";
    shortcut.setAttribute("aria-haspopup", "dialog");
    const dialog = document.createElement("dialog");
    dialog.className = "folio-dialog";
    dialog.setAttribute("aria-label", shortcut.textContent);
    const close = document.createElement("button");
    close.type = "button";
    close.textContent = cn ? "关闭" : "Close";
    close.className = "folio-dialog-close";
    const root = document.createElement("div");
    dialog.append(close, root);

    let pageLife: AbortController | undefined;
    let unmount: (() => void) | undefined;
    function releasePage() {
      pageLife?.abort();
      unmount?.();
      unmount = undefined;
      pageLife = undefined;
    }
    shortcut.addEventListener("click", () => {
      if (dialog.open) return;
      if (!dialog.isConnected) api.dom.mount(dialog, document.body);
      pageLife = new AbortController();
      unmount = mount(root, {
        locale: currentLocale(),
        signal: pageLife.signal,
        assets: api.assets && { url: async path => (await api.assets!.readDataUrl(path)).dataUrl },
        backend: api.backend,
        navigate: { async openThread(id) { await api.navigate.openThread(id); dialog.close(); } }
      });
      dialog.showModal();
    }, { signal });
    dialog.addEventListener("close", () => { if (!dialog.open) releasePage(); }, { signal });
    close.addEventListener("click", () => dialog.close(), { signal });
    function attachShortcut() {
      if (shortcut.isConnected) return;
      const target = document.querySelector("[data-app-action-sidebar-scroll]") ??
        document.querySelector("nav[data-app-navigation-rail]");
      if (target) api.dom.mount(shortcut, target, "prepend");
    }
    attachShortcut();
    const observer = new MutationObserver(attachShortcut);
    observer.observe(document.body, { childList: true, subtree: true });
    function dispose() {
      if (signal.aborted) return;
      life.abort();
      observer.disconnect();
      releasePage();
      dialog.remove();
      shortcut.remove();
      api.signal.removeEventListener("abort", dispose);
    }
    api.signal.addEventListener("abort", dispose, { once: true });
    return dispose;
  }
});
