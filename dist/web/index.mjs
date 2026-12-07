// src/navigation.ts
function connectPageNavigation(api) {
  document.addEventListener("the-folio:open-thread", (event) => {
    const { detail } = event;
    if (!api.navigate || !detail || typeof detail.threadId !== "string" || !detail.threadId.trim()) return;
    if (!event.composedPath().some((el) => el instanceof Element && el.hasAttribute("data-folio-page"))) return;
    event.preventDefault();
    detail.open = api.navigate.openThread(detail.threadId);
  }, { signal: api.signal });
}
function currentLocale() {
  return document.documentElement.lang || navigator.language || "en";
}

// src/page/index.ts
var kinds = ["todo", "bookmark", "read_later", "file"];
var statuses = ["open", "done", "unread", "reading", "archived"];
var pageSize = 25;
function mount(root, api) {
  const doc = root.ownerDocument;
  const win = doc.defaultView;
  const zh2 = /^zh/i.test(api.locale);
  const t = (en, cn) => zh2 ? cn : en;
  const kindLabel = {
    todo: t("To-dos", "待办"),
    bookmark: t("Notes", "收藏笔记"),
    read_later: t("Read later", "长篇待阅"),
    file: t("Files", "文件库")
  };
  const statusLabel = {
    open: t("Open", "未完成"),
    done: t("Done", "已完成"),
    unread: t("Unread", "未读"),
    reading: t("Reading", "阅读中"),
    archived: t("Archived", "已归档")
  };
  const priorityLabel = { low: t("Low", "低"), normal: t("Normal", "普通"), high: t("High", "高") };
  const dateFormat = new Intl.DateTimeFormat(zh2 ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" });
  const time = (iso) => dateFormat.format(new Date(iso));
  const size = (bytes) => bytes < 1024 ? bytes + " B" : bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KiB" : (bytes / 1048576).toFixed(1) + " MiB";
  function el(tag2, text = "", className = "") {
    const node = doc.createElement(tag2);
    if (text) node.textContent = text;
    if (className) node.className = className;
    return node;
  }
  function button(label2, run, className = "") {
    const btn = el("button", label2, className);
    btn.type = "button";
    btn.addEventListener("click", async () => {
      if (btn.hasAttribute("aria-busy")) return;
      btn.setAttribute("aria-busy", "true");
      try {
        await run();
      } catch (error) {
        report(error);
      } finally {
        btn.removeAttribute("aria-busy");
      }
    });
    return btn;
  }
  function field(label2, control) {
    const wrap = el("label", "", "folio-field");
    wrap.append(el("span", label2), control);
    return wrap;
  }
  function option(value, label2) {
    const opt = el("option", label2);
    opt.value = value;
    return opt;
  }
  function input(type, value = "") {
    const node = el("input");
    node.type = type;
    node.value = value;
    return node;
  }
  function select(labels, initial) {
    const node = el("select");
    for (const [value, label2] of Object.entries(labels)) node.append(option(value, label2));
    node.value = initial;
    return node;
  }
  async function invoke(method, params = {}) {
    return await api.backend.invoke("folio/" + method, params);
  }
  let active = !api.signal.aborted;
  let kind = api.initialKind && kinds.includes(api.initialKind) ? api.initialKind : "todo";
  let offset = 0;
  const previousOffsets = [];
  let listRevision = 0;
  let statsRevision = 0;
  let searchTimer = 0;
  let visible = [];
  let stats;
  const selected = /* @__PURE__ */ new Set();
  const downloads = /* @__PURE__ */ new Map();
  const shell = el("div", "", "folio-shell");
  const page = el("section", "", "folio-page");
  page.dataset.folioPage = "";
  if (api.surface) page.dataset.folioSurface = api.surface;
  page.lang = zh2 ? "zh-CN" : "en";
  shell.append(page);
  const header = el("header", "", "folio-head");
  const title = el("h1", t("The Kibisis", "神囊"));
  const brand = el("div", "", "folio-brand");
  brand.append(title);
  if (api.assets) {
    const icon = el("img", "", "folio-brand-icon");
    icon.alt = "";
    icon.width = icon.height = 68;
    void api.assets.url("assets/icon.png").then((url) => {
      if (active) {
        icon.src = url;
        brand.prepend(icon);
      }
    }).catch(() => {
    });
  }
  const add = button(t("+ New item", "＋ 新建条目"), () => openEditor(), "folio-primary");
  const refresh = button(t("Refresh", "刷新"), () => reload());
  const headerActions = el("div", "", "folio-actions");
  headerActions.append(refresh, add);
  header.append(brand, headerActions);
  const summary = el("details", "", "folio-stats");
  summary.append(el("summary", t("Library statistics", "神囊统计")));
  const metrics = el("div", "", "folio-metrics");
  summary.append(metrics);
  const tabs = el("nav", "", "folio-tabs");
  tabs.setAttribute("aria-label", t("Collections", "分类"));
  const tabButtons = /* @__PURE__ */ new Map();
  for (const tab of kinds) {
    const tabButton = button(kindLabel[tab], () => {
      if (kind === tab) return;
      kind = tab;
      statusFilter.value = "";
      resetList();
      renderTabs();
    });
    tabs.append(tabButton);
    tabButtons.set(tab, tabButton);
  }
  function renderTabs() {
    for (const [tab, btn] of tabButtons) {
      btn.replaceChildren(el("span", kindLabel[tab]));
      if (stats) btn.append(el("span", String(stats.byKind[tab]), "folio-count"));
      btn.setAttribute("aria-pressed", String(tab === kind));
    }
  }
  const search = input("search");
  search.placeholder = t("Search this collection", "搜索当前分类");
  search.setAttribute("aria-label", search.placeholder);
  const statusFilter = select({ "": t("All statuses", "全部状态"), ...statusLabel }, "");
  statusFilter.setAttribute("aria-label", t("Filter by status", "筛选状态"));
  const tag = input("search");
  tag.placeholder = t("Exact tag", "按标签筛选");
  tag.setAttribute("aria-label", tag.placeholder);
  const filters = el("form", "", "folio-filters");
  filters.setAttribute("role", "search");
  filters.append(search, statusFilter, tag);
  filters.onsubmit = (event) => {
    event.preventDefault();
    resetList();
  };
  for (const control of [search, tag]) control.addEventListener("input", () => {
    win.clearTimeout(searchTimer);
    ++listRevision;
    visible = [];
    selected.clear();
    list.replaceChildren();
    pager.replaceChildren();
    renderSelection();
    searchTimer = win.setTimeout(resetList, 180);
  });
  statusFilter.onchange = resetList;
  const notice = el("p", "", "folio-notice");
  notice.setAttribute("role", "alert");
  function report(error) {
    if (!active) return;
    const message = error instanceof Error ? error.message : String(error);
    notice.textContent = /exceeds 2 MiB/i.test(message) ? t(
      "This result exceeds the Host’s 2 MiB transfer limit.",
      "此结果超过 Host 单次传输的 2 MiB 上限。"
    ) : message;
  }
  const editorHost = el("div");
  const list = el("div", "", "folio-list");
  const resultCount = el("span", "", "folio-result");
  resultCount.setAttribute("role", "status");
  const bulk = el("div", "", "folio-bulk");
  const all = input("checkbox");
  const allLabel = el("label", "", "folio-check");
  allLabel.append(all, t("Select page", "全选本页"));
  const chosen = el("span", "", "folio-result");
  const exportButtons = ["markdown", "json"].map(
    (format) => button(format === "markdown" ? "Markdown ↓" : "JSON ↓", async () => {
      const output = await invoke(
        "export",
        { ids: [...selected], format }
      );
      save(output.fileName, new win.Blob([output.content], { type: output.mimeType }));
    })
  );
  bulk.append(allLabel, resultCount, chosen, ...exportButtons);
  const pager = el("div", "", "folio-pager");
  all.onchange = () => {
    for (const item of visible) all.checked ? selected.add(item.id) : selected.delete(item.id);
    renderSelection();
  };
  function renderSelection() {
    const num = visible.filter((item) => selected.has(item.id)).length;
    all.checked = !!visible.length && num === visible.length;
    all.indeterminate = num > 0 && num < visible.length;
    all.disabled = !visible.length;
    for (const box of list.querySelectorAll("input[data-item-id]"))
      box.checked = selected.has(box.dataset.itemId);
    chosen.textContent = selected.size ? t(selected.size + " selected", "已选 " + selected.size + " 条") : "";
    for (const btn of exportButtons) btn.disabled = !selected.size;
  }
  async function loadStats() {
    const rev = ++statsRevision;
    try {
      const data = await invoke("stats");
      if (!active || rev !== statsRevision) return;
      stats = data;
      renderTabs();
      const rows = [
        [t("All items", "全部条目"), data.total],
        [t("Open to-dos", "待完成"), data.openTodos],
        [t("Completed to-dos", "已完成待办"), data.completedTodos],
        [t("Unread", "待阅读"), data.unreadReadLater],
        [t("Reading", "阅读中"), data.readingReadLater],
        [t("File storage", "文件总大小"), size(data.totalFileBytes)],
        [t("Updated in 7 days", "近七天更新"), data.recentActivityCount7d]
      ];
      metrics.replaceChildren();
      for (const [label2, value] of rows) {
        const cell = el("div");
        cell.append(el("strong", String(value)), el("span", label2));
        metrics.append(cell);
      }
      if (data.byWorkspace.length) {
        const breakdown = el("ul", "", "folio-workspaces");
        breakdown.setAttribute("aria-label", t("By workspace", "工作区统计"));
        for (const ws of data.byWorkspace) breakdown.append(el("li", ws.workspaceTitle + " · " + ws.count));
        metrics.append(breakdown);
      }
    } catch (error) {
      if (rev === statsRevision) report(error);
    }
  }
  function resetList() {
    previousOffsets.length = 0;
    offset = 0;
    selected.clear();
    win.clearTimeout(searchTimer);
    return loadList();
  }
  async function loadList() {
    const rev = ++listRevision;
    list.setAttribute("aria-busy", "true");
    resultCount.textContent = t("Loading…", "正在读取…");
    visible = [];
    list.replaceChildren();
    pager.replaceChildren();
    renderSelection();
    try {
      const data = await invoke("items/list", {
        kind,
        limit: pageSize,
        offset,
        ...statusFilter.value && { status: statusFilter.value },
        ...search.value.trim() && { query: search.value.trim() },
        ...tag.value.trim() && { tag: tag.value.trim() }
      });
      if (!active || rev !== listRevision) return;
      if (!data.items.length && offset > 0) {
        return await resetList();
      }
      visible = data.items;
      resultCount.textContent = t(data.total + " items", "共 " + data.total + " 条");
      list.replaceChildren(...visible.map(renderItem));
      if (!visible.length) list.append(el("p", t("No items in this view.", "当前条件下没有条目。"), "folio-empty"));
      renderSelection();
      if (offset > 0 || data.hasMore) {
        const previous = button(t("Previous page", "上一页"), () => {
          offset = previousOffsets.pop() ?? 0;
          return loadList();
        });
        const next = button(t("Next page", "下一页"), () => {
          previousOffsets.push(offset);
          offset += data.items.length;
          return loadList();
        });
        previous.disabled = offset === 0;
        next.disabled = !data.hasMore;
        pager.append(previous, el("span", offset + 1 + "–" + (offset + visible.length) + " / " + data.total), next);
      }
    } catch (error) {
      if (rev === listRevision) {
        report(error);
        resultCount.textContent = t("Load failed", "读取失败");
      }
    } finally {
      if (rev === listRevision) list.removeAttribute("aria-busy");
    }
  }
  async function reload() {
    notice.textContent = "";
    await Promise.all([resetList(), loadStats()]);
  }
  async function openThread(threadId) {
    if (api.navigate?.openThread) return api.navigate.openThread(threadId);
    const detail = { threadId };
    const request = new win.CustomEvent("the-folio:open-thread", {
      bubbles: true,
      composed: true,
      cancelable: true,
      detail
    });
    if (page.dispatchEvent(request)) throw new Error(t("Open this thread in your host: ", "请在宿主中打开此对话：") + threadId);
    await detail.open;
  }
  function save(name, blob) {
    if (!active) return;
    const url = win.URL.createObjectURL(blob);
    const a = el("a");
    a.href = url;
    a.download = name;
    page.append(a);
    try {
      a.click();
    } finally {
      a.remove();
      downloads.set(url, win.setTimeout(() => {
        win.URL.revokeObjectURL(url);
        downloads.delete(url);
      }, 1e3));
    }
  }
  function renderItem(item) {
    const row = el("article", "", "folio-row");
    const check = input("checkbox");
    check.dataset.itemId = item.id;
    check.setAttribute("aria-label", t("Select ", "选择 ") + item.title);
    check.onchange = () => {
      if (check.checked) selected.add(item.id);
      else selected.delete(item.id);
      renderSelection();
    };
    const detail = el("details");
    const head = el("summary");
    const meta = [
      statusLabel[item.status],
      ...item.pinned ? [t("Pinned", "已置顶")] : [],
      ...item.priority !== "normal" ? [priorityLabel[item.priority] + t(" priority", "优先级")] : [],
      ...item.tags.map((name) => "#" + name),
      time(item.updatedAt)
    ];
    head.append(el("strong", item.title), el("span", meta.join(" · "), "folio-meta"));
    detail.append(head);
    if (item.content) detail.append(el("p", item.content, "folio-body"));
    if (item.command) {
      const pre = el("pre");
      pre.append(el("code", item.command));
      detail.append(el("h3", t("Manual server command", "服务器手动命令")), pre);
    }
    if (item.note) detail.append(el("h3", t("Personal note", "个人批注")), el("p", item.note, "folio-body"));
    if (item.fileMeta) {
      const file = item.fileMeta;
      detail.append(el("p", [
        file.fileName,
        size(file.byteSize),
        file.hasLocalSnapshot ? t("Stored snapshot", "已保存快照") : t("File reference", "文件引用")
      ].join(" · ")));
    }
    const source = item.source;
    if (source) {
      const location = [
        source.nodeName || source.nodeId,
        source.workspaceTitle || source.workspaceId,
        source.threadTitle || source.threadId,
        source.cwd,
        source.filePath,
        source.blockId,
        source.lineHint !== void 0 ? "#" + source.lineHint : "",
        source.harnessId
      ].filter(Boolean);
      if (location.length || source.excerpt) {
        detail.append(el("h3", t("Source", "对话来源")), el("p", location.join(" / "), "folio-source"));
        if (source.excerpt) detail.append(el("blockquote", source.excerpt));
      }
    }
    detail.append(el("p", t("Created ", "创建于 ") + time(item.createdAt), "folio-meta"));
    const actions = el("div", "", "folio-actions");
    actions.append(button(t("Edit", "编辑"), () => openEditor(item)));
    if (source?.threadId) actions.append(button(t("Open conversation", "打开原对话"), () => openThread(source.threadId)));
    if (item.fileMeta || item.kind === "file") actions.append(button(t("Download file", "下载文件"), async () => {
      const file = await invoke("files/read", { id: item.id });
      const bytes = Uint8Array.from(win.atob(file.contentBase64), (ch) => ch.charCodeAt(0));
      save(file.fileName, new win.Blob([bytes], { type: file.mimeType }));
    }));
    actions.append(button(t("Delete", "删除"), async () => {
      if (!win.confirm(t("Delete this item? ", "确定删除此条目？ ") + item.title)) return;
      await invoke("items/delete", { id: item.id });
      selected.delete(item.id);
      if (active) await reload();
    }, "folio-danger"));
    detail.append(actions);
    row.append(check, detail);
    return row;
  }
  function openEditor(item) {
    const editingKind = item?.kind ?? kind;
    if (editorHost.childElementCount) {
      editorHost.querySelector("input")?.focus();
      return;
    }
    const form = el("form", "", "folio-editor");
    const legend = el("h2", (item ? t("Edit", "编辑") : t("Add", "新建")) + " · " + kindLabel[editingKind]);
    const titleInput = input("text", item?.title);
    titleInput.required = true;
    const content = el("textarea");
    content.value = item?.content ?? "";
    const command = el("textarea");
    command.value = item?.command ?? "";
    const note = el("textarea");
    note.value = item?.note ?? "";
    const tags = input("text", item?.tags.join(", "));
    const status = select(
      Object.fromEntries(statuses.map((s) => [s, statusLabel[s]])),
      item?.status ?? (editingKind === "read_later" ? "unread" : "open")
    );
    const priority = select(priorityLabel, item?.priority ?? "normal");
    const pinned = input("checkbox");
    pinned.checked = item?.pinned ?? false;
    const pinLabel = el("label", "", "folio-check");
    pinLabel.append(pinned, t("Pinned", "置顶"));
    const buttons = el("div", "", "folio-actions");
    const submit = el("button", t("Save", "保存"), "folio-primary");
    submit.type = "submit";
    const closeEditor = () => {
      editorHost.replaceChildren();
      add.disabled = false;
      add.focus();
    };
    const cancel = button(t("Cancel", "取消"), closeEditor);
    buttons.append(submit, cancel);
    form.append(legend, field(t("Title", "标题"), titleInput), field(t("Content", "正文"), content));
    if (editingKind === "todo" || item?.command) form.append(field(t("Manual server command", "服务器手动命令"), command));
    form.append(field(t("Personal note", "个人批注"), note));
    const grouped = el("div", "", "folio-options");
    grouped.append(
      field(t("Tags (comma-separated)", "标签（逗号分隔）"), tags),
      field(t("Status", "状态"), status),
      field(t("Priority", "优先级"), priority),
      pinLabel
    );
    form.append(grouped);
    const upload = input("file");
    const path = input("text");
    const cwd = input("text");
    const mode = select({ upload: t("Upload from this device", "上传本机文件"), capture: t("Capture a file on the Host", "快照 Host 上的文件") }, "upload");
    if (!item && editingKind === "file") {
      let changeMode2 = function() {
        const capture = mode.value === "capture";
        upload.required = !capture;
        path.required = capture;
        fileFields.replaceChildren(...capture ? [field(t("Host workspace directory", "Host 工作区目录"), cwd), field(t("Host file path", "Host 文件路径"), path)] : [field(t("File", "文件"), upload)]);
      };
      var changeMode = changeMode2;
      const fileFields = el("div", "", "folio-file-fields");
      mode.onchange = changeMode2;
      upload.onchange = () => {
        if (!titleInput.value) titleInput.value = upload.files?.[0]?.name ?? "";
      };
      changeMode2();
      form.append(field(t("File source", "文件来源"), mode), fileFields);
    }
    const errorMessage = el("p", "", "folio-notice");
    errorMessage.setAttribute("role", "alert");
    form.append(errorMessage, buttons);
    form.onsubmit = async (event) => {
      event.preventDefault();
      if (submit.disabled || !form.reportValidity()) return;
      submit.disabled = cancel.disabled = true;
      errorMessage.textContent = "";
      try {
        const data = {
          title: titleInput.value.trim(),
          content: content.value,
          note: note.value,
          tags: item && tags.value === item.tags.join(", ") ? item.tags : tags.value.split(/[,，]/u).map((s) => s.trim()).filter(Boolean),
          status: status.value,
          priority: priority.value,
          pinned: pinned.checked
        };
        if (editingKind === "todo" || item?.command) data.command = command.value;
        if (!item && editingKind === "file") {
          if (mode.value === "capture") {
            data.source = { filePath: path.value.trim(), ...cwd.value.trim() && { cwd: cwd.value.trim() } };
            data.captureWorkspaceFile = true;
          } else {
            const file = upload.files[0];
            if (4 * Math.ceil(file.size / 3) >= 2 * 1024 * 1024) throw new Error(t(
              "This upload exceeds the Host transfer limit. Capture a file on the Host instead.",
              "上传内容超过 Host 传输上限。可切换至「快照 Host 上的文件」。"
            ));
            const url = await new Promise((resolve, reject) => {
              const reader = new win.FileReader();
              reader.onload = () => resolve(String(reader.result));
              reader.onerror = () => reject(reader.error);
              reader.readAsDataURL(file);
            });
            data.fileContentBase64 = url.slice(url.indexOf(",") + 1);
            data.fileMeta = { fileName: file.name, ...file.type && { mimeType: file.type } };
          }
        }
        if (!active) return;
        if (item) {
          const changes = Object.fromEntries(Object.entries(data).filter(([key, value]) => JSON.stringify(value) !== JSON.stringify(item[key] ?? "")));
          if (Object.keys(changes).length) await invoke("items/update", { id: item.id, ...changes });
        } else await invoke("items/create", { kind: editingKind, ...data });
        if (!active) return;
        if (editorHost.contains(form)) closeEditor();
        await reload();
      } catch (error) {
        errorMessage.textContent = error instanceof Error ? error.message : String(error);
      } finally {
        submit.disabled = cancel.disabled = false;
      }
    };
    add.disabled = true;
    editorHost.replaceChildren(form);
    titleInput.focus();
  }
  page.append(header, summary, tabs, editorHost, filters, notice, bulk, list, pager);
  function selectKind(nextKind) {
    if (!active || !kinds.includes(nextKind)) return;
    const changed = kind !== nextKind;
    kind = nextKind;
    if (changed) statusFilter.value = "";
    renderTabs();
    void resetList();
    void loadStats();
  }
  const onItemsChanged = () => {
    if (!active) return;
    void loadStats();
    if (!editorHost.childElementCount) void loadList();
  };
  const onSelectKind = (event) => {
    const nextKind = event.detail?.kind;
    if (nextKind) selectKind(nextKind);
  };
  function dispose() {
    active = false;
    api.signal.removeEventListener("abort", dispose);
    win.removeEventListener("the-folio:items-changed", onItemsChanged);
    root.removeEventListener("the-folio:select-kind", onSelectKind);
    win.clearTimeout(searchTimer);
    for (const [url, timer] of downloads) {
      win.clearTimeout(timer);
      win.URL.revokeObjectURL(url);
    }
    downloads.clear();
    shell.remove();
  }
  if (active) {
    root.append(shell);
    api.signal.addEventListener("abort", dispose, { once: true });
    win.addEventListener("the-folio:items-changed", onItemsChanged);
    root.addEventListener("the-folio:select-kind", onSelectKind);
    renderTabs();
    void reload();
  }
  return dispose;
}

// src/web/right-sidebar.ts
var ACTIVATE_EVENT = "cx-ext-right-panel:activate";
function pickText(text, locale) {
  return /^zh/i.test(locale) ? text["zh-CN"] : text.en;
}
function isHiddenSession(el) {
  return Boolean(el.closest("[hidden]"));
}
function findActiveRightPanel() {
  const openPanels = document.querySelectorAll(
    "[data-sidebar-right-panel][data-sidebar-right-open]"
  );
  for (const panel of openPanels) {
    if (!isHiddenSession(panel)) return panel;
  }
  return null;
}
function findVisibleExpandButton() {
  const buttons = document.querySelectorAll("[data-sidebar-right-expand]");
  for (const btn of buttons) {
    if (!btn.disabled && !isHiddenSession(btn)) return btn;
  }
  return null;
}
function createRightSidebarBridge(options) {
  const { id, classPrefix, title, description, iconUrl, signal, locale, dom, rightSidebar, render } = options;
  if (rightSidebar) {
    const disposeNative = rightSidebar.registerTab({
      id,
      title,
      description,
      ...iconUrl ? { icon: iconUrl } : {},
      showInGuide: true,
      pinInStrip: true,
      render(container, ctx) {
        return render(container, {
          signal: ctx.signal,
          params: ctx.params,
          onParamsChange: (listener) => ctx.onParamsChange?.(listener) ?? (() => {
          }),
          close: () => ctx.close()
        });
      }
    });
    return {
      mode: "native",
      open(params) {
        return rightSidebar.openTab(id, params === void 0 ? void 0 : { params });
      },
      dispose() {
        disposeNative();
      }
    };
  }
  const life = new AbortController();
  const guideMounts = /* @__PURE__ */ new Map();
  let activePanel;
  let surfaceMount;
  let surfaceCtrl;
  let surfaceUnmount;
  let panelAttrObserver;
  const paramsListeners = /* @__PURE__ */ new Set();
  function closeSurface() {
    panelAttrObserver?.disconnect();
    panelAttrObserver = void 0;
    paramsListeners.clear();
    if (surfaceCtrl && !surfaceCtrl.signal.aborted) surfaceCtrl.abort();
    surfaceCtrl = void 0;
    try {
      surfaceUnmount?.();
    } catch {
    }
    surfaceUnmount = void 0;
    surfaceMount?.dispose();
    surfaceMount = void 0;
    activePanel = void 0;
  }
  function buildIcon(size) {
    const wrap = document.createElement("span");
    wrap.className = `${classPrefix}-rs-icon`;
    if (iconUrl) {
      const img = document.createElement("img");
      img.src = iconUrl;
      img.width = size;
      img.height = size;
      img.alt = "";
      img.draggable = false;
      wrap.append(img);
    }
    return wrap;
  }
  function mountSurfaceInPanel(panel, params) {
    if (!dom || signal.aborted || life.signal.aborted) return false;
    if (activePanel === panel && surfaceMount?.container.isConnected) {
      if (params !== void 0) {
        for (const listener of [...paramsListeners]) listener(params);
      }
      return true;
    }
    closeSurface();
    document.defaultView?.dispatchEvent(new CustomEvent(ACTIVATE_EVENT, { detail: { id } }));
    const mounted = dom.mount(panel, "append");
    if (!mounted) return false;
    activePanel = panel;
    surfaceMount = mounted;
    mounted.container.className = `${classPrefix}-rs-surface`;
    mounted.container.dataset.cxExtRsSurface = id;
    const header = document.createElement("div");
    header.className = `${classPrefix}-rs-header`;
    const identity = document.createElement("div");
    identity.className = `${classPrefix}-rs-identity`;
    const titleEl = document.createElement("span");
    titleEl.className = `${classPrefix}-rs-title`;
    titleEl.textContent = pickText(title, locale());
    identity.append(buildIcon(16), titleEl);
    const closeBtn = document.createElement("button");
    closeBtn.type = "button";
    closeBtn.className = `${classPrefix}-rs-close`;
    const closeLabel = /^zh/i.test(locale()) ? "关闭" : "Close";
    closeBtn.setAttribute("aria-label", closeLabel);
    closeBtn.title = closeLabel;
    closeBtn.textContent = "×";
    closeBtn.addEventListener("click", closeSurface, { signal: life.signal });
    header.append(identity, closeBtn);
    const body = document.createElement("div");
    body.className = `${classPrefix}-rs-body`;
    mounted.container.append(header, body);
    const ctrl = new AbortController();
    surfaceCtrl = ctrl;
    const unmount = render(body, {
      signal: ctrl.signal,
      params,
      onParamsChange: (listener) => {
        paramsListeners.add(listener);
        return () => paramsListeners.delete(listener);
      },
      close: closeSurface
    });
    if (typeof unmount === "function") surfaceUnmount = unmount;
    panelAttrObserver = new MutationObserver(() => {
      if (!panel.isConnected || !panel.hasAttribute("data-sidebar-right-open") || isHiddenSession(panel)) {
        closeSurface();
      }
    });
    panelAttrObserver.observe(panel, { attributes: true, attributeFilter: ["data-sidebar-right-open"] });
    return true;
  }
  function openInSidebar(params) {
    if (signal.aborted || life.signal.aborted || !dom) return false;
    const panel = findActiveRightPanel();
    if (panel) return mountSurfaceInPanel(panel, params);
    const expandBtn = findVisibleExpandButton();
    if (!expandBtn) return false;
    expandBtn.click();
    let tries = 0;
    const waitOpen = () => {
      if (signal.aborted || life.signal.aborted) return;
      const opened = findActiveRightPanel();
      if (opened) {
        mountSurfaceInPanel(opened, params);
        return;
      }
      if (++tries < 20) {
        if (typeof requestAnimationFrame === "function") requestAnimationFrame(waitOpen);
        else setTimeout(waitOpen, 16);
      }
    };
    waitOpen();
    return true;
  }
  function createGuideCapsule(guide) {
    if (!dom) return void 0;
    const mounted = dom.mount(guide, "append");
    if (!mounted) return void 0;
    mounted.container.className = `${classPrefix}-rs-guide-cell`;
    mounted.container.dataset.cxExtRsGuideCell = id;
    const btn = document.createElement("button");
    btn.type = "button";
    btn.className = `${classPrefix}-rs-guide-entry`;
    btn.dataset.sidebarRightGuideEntry = `cx-ext-right-tab:${id}:${id}`;
    const textWrap = document.createElement("span");
    textWrap.className = `${classPrefix}-rs-guide-text`;
    const titleSpan = document.createElement("span");
    titleSpan.className = `${classPrefix}-rs-guide-title`;
    titleSpan.textContent = pickText(title, locale());
    const descSpan = document.createElement("span");
    descSpan.className = `${classPrefix}-rs-guide-desc`;
    descSpan.textContent = pickText(description, locale());
    textWrap.append(titleSpan, descSpan);
    btn.append(buildIcon(24), textWrap);
    btn.addEventListener("click", () => {
      const panel = guide.closest("[data-sidebar-right-panel]");
      if (panel) mountSurfaceInPanel(panel);
      else openInSidebar();
    }, { signal: life.signal });
    mounted.container.append(btn);
    return mounted;
  }
  function syncGuides() {
    if (signal.aborted || life.signal.aborted || !dom || typeof document === "undefined") return;
    const guides = new Set(document.querySelectorAll("[data-sidebar-right-guide]"));
    for (const [guide, mount2] of [...guideMounts.entries()]) {
      if (!guides.has(guide) || !guide.isConnected || !mount2.container.isConnected) {
        mount2.dispose();
        guideMounts.delete(guide);
      }
    }
    for (const guide of guides) {
      if (guideMounts.has(guide)) continue;
      if (guide.querySelector(`[data-cx-ext-rs-guide-cell="${id}"]`)) continue;
      const mounted = createGuideCapsule(guide);
      if (mounted) guideMounts.set(guide, mounted);
    }
    if (activePanel && (!activePanel.isConnected || isHiddenSession(activePanel))) {
      closeSurface();
    }
  }
  let syncPending = false;
  function scheduleSync() {
    if (syncPending || signal.aborted || life.signal.aborted) return;
    syncPending = true;
    const run = () => {
      syncPending = false;
      syncGuides();
    };
    if (typeof queueMicrotask === "function") queueMicrotask(run);
    else Promise.resolve().then(run);
  }
  const onOtherActivate = (event) => {
    const otherId = event.detail?.id;
    if (otherId && otherId !== id) closeSurface();
  };
  const onDocumentClick = (event) => {
    if (!activePanel || !(event.target instanceof Element)) return;
    const target = event.target;
    if (surfaceMount?.container.contains(target)) return;
    const strip = target.closest("[data-dockkit-strip]");
    if (strip && activePanel.contains(strip)) {
      if (target.closest("[data-sidebar-right-mode], [data-sidebar-right-toggle]")) return;
      if (target.closest("button, [role='tab']")) closeSurface();
    }
  };
  if (typeof document !== "undefined") {
    document.defaultView?.addEventListener(ACTIVATE_EVENT, onOtherActivate, { signal: life.signal });
    document.addEventListener("click", onDocumentClick, { capture: true, signal: life.signal });
  }
  const observer = typeof MutationObserver !== "undefined" && typeof document !== "undefined" && document.body ? new MutationObserver(scheduleSync) : void 0;
  observer?.observe(document.body, { childList: true, subtree: true });
  syncGuides();
  function dispose() {
    if (life.signal.aborted) return;
    life.abort();
    observer?.disconnect();
    closeSurface();
    for (const mount2 of guideMounts.values()) mount2.dispose();
    guideMounts.clear();
  }
  signal.addEventListener("abort", dispose, { once: true });
  return {
    mode: "dom",
    open: openInSidebar,
    dispose
  };
}

// src/web/index.ts
var RIGHT_SIDEBAR_TAB_ID = "the-folio";
var conversation = '[data-cx-region="conversation"]';
var transcript = "[data-conversation-content]";
var answer = "[data-selection-answer]";
var selectionPopoverSelector = '[data-selection-actions][data-placement]:not([role="dialog"])';
var excluded = "button,textarea,input,[contenteditable=true],[data-code-block-banner],[data-code-block-controls],[data-selection-actions],[hidden],[aria-hidden=true]";
var zh = () => /^zh/i.test(currentLocale());
var label = (en, cn) => zh() ? cn : en;
var CAPTURE_ACTIONS = [
  {
    kind: "todo",
    en: "To-do",
    cn: "待办",
    tipEn: "Save selection to The Kibisis · To-do",
    tipCn: "存入神囊 · 待办",
    paths: ["M9 11l3 3L22 4", "M21 12v7a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h11"]
  },
  {
    kind: "bookmark",
    en: "Bookmark",
    cn: "收藏",
    tipEn: "Save selection to The Kibisis · Bookmark",
    tipCn: "存入神囊 · 收藏笔记",
    paths: ["M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"]
  },
  {
    kind: "read_later",
    en: "Read later",
    cn: "待阅",
    tipEn: "Save selection to The Kibisis · Read later",
    tipCn: "存入神囊 · 长篇待阅",
    paths: ["M2 3h6a4 4 0 0 1 4 4v14a3 3 0 0 0-3-3H2z", "M22 3h-6a4 4 0 0 0-4 4v14a3 3 0 0 1 3-3h7z"]
  }
];
function createActionIcon(paths) {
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
function plainText(node) {
  const copy = document.createElement("div");
  copy.append(node.cloneNode(true));
  copy.querySelectorAll(excluded).forEach((el) => el.remove());
  copy.querySelectorAll("br").forEach((el) => el.replaceWith("\n"));
  copy.querySelectorAll("p,pre,li,blockquote,h1,h2,h3,h4,h5,h6").forEach((el) => el.after("\n"));
  return copy.textContent?.replace(/^\n+|\n+$/g, "") ?? "";
}
function shellCode(pre) {
  const cls = pre?.querySelector("code")?.className || "";
  const banner = pre?.closest(".md-code-block")?.querySelector("[data-code-block-banner]");
  const heading = banner?.firstElementChild;
  const language = cls.match(/language-([\w-]+)/)?.[1] ?? (heading?.firstElementChild ?? heading)?.textContent?.trim();
  return /^(?:sh|bash|shell|zsh|fish|ksh)$/i.test(language || "");
}
function parseFolioKind(params) {
  if (!params || typeof params !== "object") return void 0;
  const candidate = params.kind;
  if (candidate === "todo" || candidate === "bookmark" || candidate === "read_later" || candidate === "file") {
    return candidate;
  }
  return void 0;
}
function resolveIconUrl(api) {
  if (typeof api.assets?.url !== "function") return void 0;
  try {
    const url = api.assets.url("assets/icon.png");
    return typeof url === "string" && url.trim() ? url : void 0;
  } catch {
    return void 0;
  }
}
function findSelectionPopover() {
  const nodes = document.querySelectorAll(selectionPopoverSelector);
  for (const node of nodes) {
    if (node.querySelector("textarea")) continue;
    if (!node.querySelector("button")) continue;
    return node;
  }
  return null;
}
function activate(api) {
  const life = new AbortController();
  const { signal } = life;
  if (api.signal.aborted) return;
  connectPageNavigation({ signal, navigate: api.navigate });
  let popoverHost;
  let popoverMount;
  let toastMount;
  let toastTimer;
  let cachedClip;
  let saving = false;
  function activeSession() {
    if (api.session) return api.session.getActive();
    const id = document.querySelector(conversation + " [data-conversation-session]")?.dataset.conversationSession;
    return id ? { id } : null;
  }
  function readSelectionClip() {
    const session = activeSession();
    if (!session || session.isBlank) return void 0;
    const selection = document.getSelection();
    if (!selection || selection.isCollapsed || !selection.rangeCount) return void 0;
    const range = selection.getRangeAt(0);
    const el = (node) => node instanceof Element ? node : node.parentElement;
    const first = el(range.startContainer);
    const last = el(range.endContainer);
    if (!first || !last || !first.closest(conversation) || first.closest(excluded) || last.closest(excluded)) {
      return void 0;
    }
    const area = first.closest(answer + "," + transcript);
    if (!area || !(first.closest(transcript) ?? area).contains(last)) return void 0;
    const text = plainText(range.cloneContents());
    if (!text.trim()) return void 0;
    const pre = first.closest("pre");
    const reply = first.closest(answer);
    const blockId = reply?.contains(last) ? reply.getAttribute("data-selection-answer") || void 0 : void 0;
    const source = { threadId: session.id, excerpt: text.slice(0, 280) };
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
      cachedClip = void 0;
    }
    return void 0;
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
    if (toastTimer !== void 0) {
      clearTimeout(toastTimer);
      toastTimer = void 0;
    }
    toastMount?.dispose();
    toastMount = void 0;
  }
  function showToast(message, options = {}) {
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
    toastTimer = setTimeout(dismissToast, options.error ? 4e3 : 2800);
  }
  function setGroupBusy(busy) {
    if (!popoverMount) return;
    for (const btn of popoverMount.container.querySelectorAll("button[data-kind]")) {
      btn.disabled = busy;
      if (busy) btn.setAttribute("aria-busy", "true");
      else btn.removeAttribute("aria-busy");
    }
  }
  async function save(kind) {
    if (saving || signal.aborted) return;
    const session = activeSession();
    const live = readSelectionClip();
    const current = live ?? (cachedClip && cachedClip.source.threadId === session?.id ? cachedClip : void 0);
    if (!current || !session || current.source.threadId !== session.id) return;
    saving = true;
    setGroupBusy(true);
    try {
      await api.backend.invoke("folio/items/create", {
        kind,
        title: current.text.trim().split(/\r?\n/)[0].slice(0, 100),
        content: current.text,
        source: current.source,
        ...kind === "todo" && current.shell ? { command: current.text } : {}
      });
      if (signal.aborted) return;
      cachedClip = void 0;
      clearConversationSelection();
      document.defaultView?.dispatchEvent(new CustomEvent("the-folio:items-changed", { detail: { kind } }));
      const actionMeta = CAPTURE_ACTIONS.find((item) => item.kind === kind);
      showToast(
        label(`Saved to The Kibisis · ${actionMeta.en}`, `已存入神囊 · ${actionMeta.cn}`),
        { kind }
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
    popoverMount = void 0;
    popoverHost = void 0;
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
    mounted.container.addEventListener("pointerdown", (event) => {
      event.preventDefault();
    }, { signal });
    mounted.container.addEventListener("mousedown", (event) => {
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
  let syncFrame;
  function schedulePopoverSync() {
    if (signal.aborted) return;
    syncSelectionPopover();
    if (typeof requestAnimationFrame === "function" && syncFrame === void 0) {
      syncFrame = requestAnimationFrame(() => {
        syncFrame = void 0;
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
      "zh-CN": "整理对话中的待办、收藏笔记、长篇待阅与文件"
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
        ...initialKind ? { initialKind } : {},
        assets: api.assets ? { url: async (path) => api.assets.url(path) } : void 0,
        backend: api.backend,
        navigate: api.navigate
      });
      const offParams = ctx.onParamsChange((nextParams) => {
        const nextKind = parseFolioKind(nextParams);
        if (nextKind) {
          container.dispatchEvent(new CustomEvent("the-folio:select-kind", { detail: { kind: nextKind } }));
        }
      });
      return () => {
        offParams();
        unmount();
      };
    }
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
    cachedClip = void 0;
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
    if (syncFrame !== void 0 && typeof cancelAnimationFrame === "function") {
      cancelAnimationFrame(syncFrame);
      syncFrame = void 0;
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
export {
  activate
};
