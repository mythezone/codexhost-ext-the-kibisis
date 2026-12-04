export type FolioItemKind = "todo" | "bookmark" | "read_later" | "file";
export type FolioItemStatus = "open" | "done" | "unread" | "reading" | "archived";
export type FolioPriority = "low" | "normal" | "high";

export interface FolioSourceRef {
  nodeId?: string;
  nodeName?: string;
  workspaceId?: string;
  workspaceTitle?: string;
  cwd?: string;
  threadId?: string;
  threadTitle?: string;
  harnessId?: string;
  blockId?: string;
  excerpt?: string;
  filePath?: string;
  lineHint?: number;
}

export interface FolioFileMeta {
  fileName: string;
  relativePath?: string;
  absolutePath?: string;
  mimeType?: string;
  byteSize: number;
  sha256?: string;
  vaultBlobId?: string;
  hasLocalSnapshot: boolean;
}

export interface FolioItem {
  id: string;
  kind: FolioItemKind;
  status: FolioItemStatus;
  title: string;
  content: string;
  command?: string;
  note?: string;
  tags: string[];
  priority: FolioPriority;
  pinned: boolean;
  source?: FolioSourceRef;
  fileMeta?: FolioFileMeta;
  createdAt: string;
  updatedAt: string;
  completedAt?: string;
}
