"use strict";
(() => {
  // src/page/index.ts
  var kinds = ["todo", "bookmark", "read_later", "file"];
  var statuses = ["open", "done", "unread", "reading", "archived"];
  var pageSize = 25;
  function mount(root, api) {
    const doc = root.ownerDocument;
    const win = doc.defaultView;
    const zh = /^zh/i.test(api.locale);
    const t = (en, cn) => zh ? cn : en;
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
    const dateFormat = new Intl.DateTimeFormat(zh ? "zh-CN" : "en", { dateStyle: "medium", timeStyle: "short" });
    const time = (iso) => dateFormat.format(new Date(iso));
    const size = (bytes) => bytes < 1024 ? bytes + " B" : bytes < 1048576 ? (bytes / 1024).toFixed(1) + " KiB" : (bytes / 1048576).toFixed(1) + " MiB";
    function el(tag2, text = "", className = "") {
      const node = doc.createElement(tag2);
      if (text) node.textContent = text;
      if (className) node.className = className;
      return node;
    }
    function button(label, run, className = "") {
      const btn = el("button", label, className);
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
    function field(label, control) {
      const wrap = el("label", "", "folio-field");
      wrap.append(el("span", label), control);
      return wrap;
    }
    function option(value, label) {
      const opt = el("option", label);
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
      for (const [value, label] of Object.entries(labels)) node.append(option(value, label));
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
    page.lang = zh ? "zh-CN" : "en";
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
        for (const [label, value] of rows) {
          const cell = el("div");
          cell.append(el("strong", String(value)), el("span", label));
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

  // src/desktop/index.ts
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
      let pageLife;
      let unmount;
      function releasePage() {
        pageLife?.abort();
        unmount?.();
        unmount = void 0;
        pageLife = void 0;
      }
      shortcut.addEventListener("click", () => {
        if (dialog.open) return;
        if (!dialog.isConnected) api.dom.mount(dialog, document.body);
        pageLife = new AbortController();
        unmount = mount(root, {
          locale: currentLocale(),
          signal: pageLife.signal,
          assets: api.assets && { url: async (path) => (await api.assets.readDataUrl(path)).dataUrl },
          backend: api.backend,
          navigate: { async openThread(id) {
            await api.navigate.openThread(id);
            dialog.close();
          } }
        });
        dialog.showModal();
      }, { signal });
      dialog.addEventListener("close", () => {
        if (!dialog.open) releasePage();
      }, { signal });
      close.addEventListener("click", () => dialog.close(), { signal });
      function attachShortcut() {
        if (shortcut.isConnected) return;
        const target = document.querySelector("[data-app-action-sidebar-scroll]") ?? document.querySelector("nav[data-app-navigation-rail]");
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
})();
