import type { FolioItem, FolioItemKind } from "../types.js";

const headings: Record<FolioItemKind, string> = {
  todo: "Todos / 待办", bookmark: "Bookmarks / 收藏笔记",
  read_later: "Read later / 待阅", file: "Files / 文件库",
};

function fencedCommand(command: string) {
  const longest = command.match(/`+/g)?.reduce((n, run) => Math.max(n, run.length), 0) ?? 0;
  const fence = "`".repeat(Math.max(3, longest + 1));
  return [fence + "sh", command, fence].join("\n");
}

function markdown(items: FolioItem[], generatedAt: string) {
  const lines = ["# The Kibisis · 神囊", "", `Generated: ${generatedAt} · Items: ${items.length}`];
  for (const [kind, heading] of Object.entries(headings)) {
    const group = items.filter(item => item.kind === kind);
    if (!group.length) continue;
    lines.push("", "## " + heading);
    for (const item of group) {
      lines.push("", "### " + item.title.replace(/[\r\n]+/g, " "), "",
        "- ID: " + item.id, "- Status: " + item.status, "- Priority: " + item.priority,
        "- Created: " + item.createdAt, "- Updated: " + item.updatedAt);
      if (item.completedAt) lines.push("- Completed: " + item.completedAt);
      if (item.pinned) lines.push("- Pinned: true");
      if (item.tags.length) lines.push("- Tags: " + item.tags.join(", "));
      if (item.content) lines.push("", item.content);
      if (item.command) lines.push("", "#### Command / 命令", "", fencedCommand(item.command));
      if (item.note) lines.push("", "#### Note / 批注", "", item.note);
      if (item.source) {
        lines.push("", "#### Source / 对话溯源", "");
        for (const [key, value] of Object.entries(item.source)) lines.push(`- ${key}: ${value}`);
      }
      if (item.fileMeta) {
        lines.push("", "#### File / 文件", "");
        for (const [key, value] of Object.entries(item.fileMeta)) lines.push(`- ${key}: ${value}`);
      }
    }
  }
  return lines.join("\n") + "\n";
}

export function exportItems(items: FolioItem[], format: "json" | "markdown") {
  const generatedAt = new Date().toISOString();
  const metadata = { extensionId: "the-folio", protocolVersion: 1, exportedAt: generatedAt, itemCount: items.length };
  const json = format === "json";
  return {
    format, generatedAt, itemCount: items.length,
    fileName: `the-folio-${generatedAt.replace(/[:.]/g, "-")}.${json ? "json" : "md"}`,
    mimeType: json ? "application/json" : "text/markdown",
    content: json ? JSON.stringify({ ...metadata, items }, null, 2) : markdown(items, generatedAt),
  };
}
