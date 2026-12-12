# The Kibisis · 神囊

[English](README.md) · [下载安装包](https://github.com/mythezone/codexhost-ext-the-kibisis/releases/latest/download/the-folio.zip)

神囊把对话中需要稍后处理的内容存到同一台 CodexHost。待办可以单独保留服务器命令和执行批注，收藏笔记适合沉淀结论，长篇待阅可以标记阅读进度，文件库可以保存原始字节。Codex Desktop、CodexHost Web 和接入同一 Host 的 reMU / iCodexHost 共享条目、快照和完成状态。命令始终作为文本保存，执行由用户自行安排。

Kibisis（κίβισις）是希腊神话中珀尔修斯从宁芙手中取得的袋囊。「神囊」与同系列的议事厅、缪斯殿一样，以古代文化中的具体器物或场所命名。[《书库》2.4.2，珀尔修斯数字图书馆](https://beta.perseus.tufts.edu/urn:cts:greekLit:tlg0548.tlg001.perseus-eng2/section:2.4.2/)

原「典册」（The Folio）用户可直接更新到神囊。宿主根据扩展 ID `the-folio` 打开已有的条目及文件快照，reMU / iCodexHost 继续通过 `folio/*` 协议连接。

## 安装与打开

1. 在支持统一 Host 扩展 v2 的 CodexHost Web 打开「插件」，或在 Codex Desktop 打开「设置 → 插件」。
2. 选择「导入插件」，导入发布资产 `the-folio.zip` 并启用「神囊」。更新时可从已安装插件的详情页操作。开发时也可导入构建目录。[下载稳定版 ZIP](https://github.com/mythezone/codexhost-ext-the-kibisis/releases/latest/download/the-folio.zip) · [dist/](dist/)
3. 在 Web 插件工作区切换至「神囊」页签，或点插件卡片的「打开页面」。Desktop 也可使用侧栏的「神囊」按钮。打开后按 Esc 关闭。
4. 在 reMU / iCodexHost 连接同一 Host 节点。App 自带的市场卡片若仍显示「典册 · The Folio」，请通过「打开典册工作台」进入。可用下文的健康检查核对扩展 ID 和协议版本。每台 Host 管理自己的数据。

| 浅色 | 深色 |
| --- | --- |
| ![神囊管理页浅色模式](assets/screenshots/kibisis-light.webp) | ![神囊管理页深色模式](assets/screenshots/kibisis-dark.webp) |

**从对话收录。** 在 Web 对话中划选原文，或点击所需的完整回复、代码块，展开对话区的「存入神囊」，检查预览后选择待办、收藏笔记或待阅。直接展开时可收录最近一条已显示的回复。标有 Shell、Bash、Zsh 等 Shell 语言的代码块存为待办时，也会填入独立的命令字段。扩展保留线程 ID、原文摘录和可用的块 ID，并从会话 API 获取宿主已提供的工作区及线程信息。

**处理与回看。** 在四个分类间切换，用关键词、状态和标签筛选，展开条目即可查看正文、批注、命令和来源。「编辑」可修改状态、优先级及置顶。「打开原对话」调用宿主的线程导航。当前独立管理页通过同包 Web / Desktop 入口获取此能力。旧 Web 若仅提供对话区的线程 ID，收录仍保留 ID。缺少导航能力时页面显示可供查找的 ID。

**查看统计与导出。** 展开「神囊统计」可查看各类数量、待办和待阅进度、文件大小、工作区分布及近七天活动。「全选本页」可与后续页的选择叠加，然后点击 Markdown 或 JSON 下载。更换分类或筛选条件会清空选择。其他客户端有修改时，点「刷新」读取最新数据。

**保存文件。** 在「文件库 → 新建条目」选择「上传本机文件」或「快照 Host 上的文件」。例如在工作区目录填写 `/srv/project`，在文件路径填写 `reports/weekly.md`。快照完成后可移动或删除原文件，条目内的「下载文件」仍可取回保存时的字节。

## 客户端接入

扩展 ID 为 `the-folio`，扩展版本为 `0.3.1`，Folio 协议版本为 `1`。页面和注入入口使用 `api.backend.invoke(method, params)`，直接得到方法返回值。移动端通过已认证的 Host 通道调用 `codexhost/extensions/backend/invoke`。使用 Web 网关时，向 `/api/ch/v1/rpc` 发送以下 JSON。

```json
{
  "method": "codexhost/extensions/backend/invoke",
  "params": {
    "id": "the-folio",
    "method": "folio/items/create",
    "params": {
      "kind": "todo",
      "title": "下次维护时检查磁盘空间",
      "command": "df -h /srv",
      "note": "检查后记录可用容量",
      "tags": ["维护"],
      "priority": "high",
      "source": {
        "workspaceId": "ops",
        "workspaceTitle": "运维",
        "cwd": "/srv/project",
        "threadId": "替换为实际线程ID",
        "threadTitle": "维护计划"
      }
    }
  }
}
```

Host 方法结果有一层 `{ "result": <Folio 方法返回值> }`。HTTP 网关还包装一层 RPC 结果，例如上例通过 HTTP 读取 `body.result.result.item.id`。优先检查 `body.error`。认证使用宿主的登录 Cookie 或授权的 Bearer token。已持有安装代次的客户端可在扩展 ID 旁传入 `activationId`，更新后重新获取。传给 Folio 的缺省字段应省略。

| 方法 | 入参 | Folio 方法返回值 |
| --- | --- | --- |
| `folio/health` | `{}` | `{ ok: true, extensionId: "the-folio", version, protocolVersion: 1, dataDir, itemCount }` |
| `folio/items/list` | 可选 `kind, status, query, tag, workspaceId, threadId, limit, offset` | `{ items, total, hasMore }` |
| `folio/items/get` | `{ id }` | `{ item }` |
| `folio/items/create` | 必填 `kind, title`。可选 `content, command, note, tags, priority, status, pinned, source, fileMeta, fileContentBase64, captureWorkspaceFile` | `{ item }` |
| `folio/items/update` | 必填 `id`。可选 `title, content, command, note, status, kind, tags, priority, pinned` | `{ item }` |
| `folio/items/delete` | `{ id }` 或 `{ ids: [...] }`，同时提供时取并集 | `{ deletedIds }`，仅包含实际删除的 ID |
| `folio/files/read` | `{ id }` 或 `{ path, cwd? }` | `{ id?, fileName, mimeType, byteSize, sha256, contentBase64 }` |
| `folio/stats` | `{ workspaceId? }` | `{ total, byKind, openTodos, completedTodos, unreadReadLater, readingReadLater, totalFileBytes, byWorkspace, recentActivityCount7d }` |
| `folio/export` | 必填 `format`（`"markdown"` 或 `"json"`）。可选 `ids, kind, status` | `{ format, fileName, mimeType, content, itemCount, generatedAt }` |

条目必含 `id, kind, status, title, content, tags, priority, pinned, createdAt, updatedAt`，也可含 `command, note, source, fileMeta, completedAt`。所有字段和枚举的具体类型见源码。[公共 TypeScript 定义](src/types.ts)

| 结构 | 字段 |
| --- | --- |
| `FolioSourceRef` | 所有字段均可选。节点 `nodeId, nodeName`，工作区 `workspaceId, workspaceTitle, cwd`，对话 `threadId, threadTitle, harnessId, blockId, excerpt`，文件定位 `filePath, lineHint`。 |
| `FolioFileMeta` | 必含 `fileName, byteSize, hasLocalSnapshot`。可选 `relativePath, absolutePath, mimeType, sha256, vaultBlobId`。创建时接受部分元信息，快照标记和 blob ID 由服务端生成。 |

- **默认值与更新。** `kind` 可取 `todo, bookmark, read_later, file`。待阅初始为 `unread`，其余初始为 `open`。状态还包括 `done, reading, archived`。优先级可取 `low, normal, high`，默认 `normal`。正文默认为空串，标签为空数组，置顶为 `false`。日期使用 UTC ISO-8601 字符串。每次更新刷新 `updatedAt`。进入 `done` 写入 `completedAt`，切至 `open` 清除。编辑时只传要修改的字段。
- **列表。** 按置顶优先、其后按最近修改时间降序。过滤条件取交集。关键词匹配标题、正文、命令、批注、标签、文件名／路径和溯源字段，忽略大小写。单个标签和工作区／线程 ID 精确匹配。默认 `offset=0, limit=100`，两者均为非负整数。服务端会按消息字节上限缩短长文页面。遍历时传正数 `limit`，按实际 `items.length` 累加 `offset`，直至 `hasMore=false`。
- **统计。** `byKind` 总是提供四类计数。待办中的 `done` 计入已完成，其余未归档的待办计入待完成。待阅分别统计 `unread` 和 `reading`。文件容量按文件类条目的元信息累加，同一份快照被两条记录引用时分别计数。工作区行形如 `{workspaceId?,workspaceTitle,count}`。七天活动数按近期创建或更新的条目去重计数。
- **导出。** `ids`、分类和状态可叠加。不传过滤条件导出全部。`ids: []` 导出零条。Markdown 按分类分组，保留命令代码块、批注、原对话元信息与时间。JSON 的 `content` 是含 `extensionId, protocolVersion, exportedAt, itemCount, items` 的 JSON 文本，`items` 是完整对象。文件字节另走 `folio/files/read`。
- **失败与重试。** 类型／枚举不合法、条目不存在或文件不可读时，RPC 返回错误。可按 ID 重试查询或删除。创建成功会分配新 ID。若提交后连接中断，先按来源线程或标题查询，避免重复创建。跨设备同时改写同一字段时，以后端最后一次处理的写入为准。

### 文件路径和传输容量

`kind: "file"` 时，`fileContentBase64` 接受标准带填充的 Base64 字符串（空文件传空串）。若同时给出快照开关，优先采用上传的内容。另一种方式是传入 `captureWorkspaceFile: true` 和 `source.filePath`。两种方式都会计算真实字节数和 SHA-256，返回 `hasLocalSnapshot: true`。单独传入路径／文件元信息可建立引用，下载时读取当时的文件。

```js
const { item } = await api.backend.invoke("folio/items/create", {
  kind: "file",
  title: "周报快照",
  source: { cwd: "/srv/project", filePath: "reports/weekly.md" },
  captureWorkspaceFile: true
});
const file = await api.backend.invoke("folio/files/read", { id: item.id });
// 将 file.contentBase64 解码为字节，可用 file.sha256 校验。
```

相对路径需要绝对的 `cwd`。传入工作区目录后，服务端会校验真实路径，拒绝 `..` 路径段、越过工作区的符号链接和非普通文件。只传绝对路径时，该路径指向 Host 上的文件，作用域为其真实父目录。宿主以其系统账户打开文件，调用者提供的 `cwd` 取自请求。请只向可信客户端授予此 Host 的扩展调用权限。

按 ID 读取时，优先校验并返回快照。在缺少快照且有原路径时，按 `fileMeta.absolutePath` 或 `source.filePath` 回读，返回实际读到的 SHA-256。校验失败的快照会报错。浏览器下载和移动端落盘都应使用返回的 `fileName` 和 `mimeType`。

**两项上限分别生效。** 单文件快照支持到 **50 MiB（含）**。参考 Host 的 Node 后端 IPC 将每条 UTF-8 JSON 消息限制在 **2 MiB**。Base64 膨胀和元信息使一次上传或下载可承载的原文件略小于 **1.5 MiB**。大文件可在 Host 上按路径建立快照，但当前单次 `files/read` 无法把超过消息上限的结果传回客户端。大批量文本导出也受此限制，可以缩小选中集合。

## 数据位置与备份

宿主为每个启用的扩展启动一个 Node 后端。前端关闭后数据仍在 Host，禁用后端并重新启用可继续使用。数据目录可通过 `folio/health` 查询，通常为 `$CODEXHOST_DATA_DIR/host-extension-data/the-folio/`。

```text
the-folio/
  items.json       条目与元信息索引
  blobs/<sha256>   已保存的原始文件字节
```

同一实例的请求串行处理，索引和快照在临时文件完成写入、同步后原子重命名。索引损坏，或 `items.json` 缺失但仍有快照时，后端会停止加载并保留快照。请先复制整个数据目录，再从备份恢复对应的索引，最后重新启用神囊。相同字节共用快照，删除最后一个引用后回收 blob。备份或还原时先禁用神囊，整体复制数据目录。索引会驻留内存并在变更时整体重写。

## 从源码构建与测试

需要 Node.js 22.19 或更新的 22.x，或 Node.js 24.x、npm，以及命令行 `zip` 和 `unzip`。扩展运行时只使用宿主 API、浏览器 API 和 Node 内置模块。

```sh
npm ci
npm test          # 类型检查、构建、打包，随后运行全部自动化测试
npm run build     # 仅重新生成 dist/
npm run pack      # 重建并在 dist-release/ 生成 the-folio.zip
```

本地测试使用临时数据目录，覆盖九个 RPC、并发写入、重启恢复、损坏索引、长文分页、文件大小和路径边界、快照回收、统计与导出。前端测试加载交付的入口，检查 Web 收录、Desktop 侧栏、管理页操作、卸载清理以及发布包内容。

有一份已构建的 CodexHost 源码时，还可用 **Node 24** 运行真实 Host 验收。脚本从 ZIP 安装并启用神囊，创建两个独立 Host 客户端，跨连接读写，然后测试禁用、重启后的持久化及删除回收。它使用临时 Host 数据目录，结束时清理。在 macOS / Linux 上还用 `pgrep` 核对后端进程数。

```sh
node scripts/verify-host.mjs /path/to/codex-host
```

该验收需要参考仓库的 `target/debug/codexhost`、`packages/host-runtime/dist` 及 `packages/desktop-control/dist`。更新 ZIP 后重跑即可复核实际交付版本。

### 0.2.0 验证记录

23 项自动化测试全部通过。另用真实 Host 安装原版 0.1.0，创建带命令的待办和文件快照，再通过 Host 更新接口换成 0.2.0。两个客户端在同一数据目录中读回了原条目、完成状态和快照字节。新版管理页也通过了浅色和深色主题下的 320、390、768、1160 像素宽度检查。

### 0.1.0 验证记录

- 隔离 Host 从 ZIP 安装后，两个独立连接共用一个后端 PID。禁用时进程退出，重新启用后得到新 PID，原条目及快照仍可读取。
- 真实 CodexHost Web 和无头 Chromium 完成了从测试会话收录回复、在管理页选择并下载 JSON、核对线程 ID、点击来源返回原会话的流程。对话回复由 Host 的测试 Harness 生成。
- 管理页还在 320、390、768 和 1440 像素宽度下做过浏览器检查。二进制上传后，下载文件与原内容逐字节一致。
- 用 iCodexHost 的 Swift 模型和解析器校验了条目、日期、文件内容及导出结果。所检查的 App 版本每节点取一次 `list(limit: 500)`。后续接入方若要显示完整大库，需要继续请求 `hasMore` 指示的页面。原生 iOS 界面及 Codex Desktop 实际窗口尚未做人工验收，Desktop 侧栏入口通过了自动化 DOM 测试。
