type Navigate = { openThread(id: string): Promise<void> };

// Current page hosts expose navigation on the injection API, in the same document.
export function connectPageNavigation(api: { navigate?: Navigate; signal: AbortSignal }) {
  document.addEventListener("the-folio:open-thread", event => {
    const { detail } = event as CustomEvent<{ threadId: string; open?: Promise<void> }>;
    if (!api.navigate || !detail || typeof detail.threadId !== "string" || !detail.threadId.trim()) return;
    if (!event.composedPath().some(el => el instanceof Element && el.hasAttribute("data-folio-page"))) return;
    event.preventDefault();
    detail.open = api.navigate.openThread(detail.threadId);
  }, { signal: api.signal });
}

export function currentLocale() {
  return document.documentElement.lang || navigator.language || "en";
}
