import { createHash, randomUUID } from "node:crypto";
import { constants } from "node:fs";
import { lstat, mkdir, open, readdir, realpath, rename, rm, stat } from "node:fs/promises";
import path from "node:path";
import type { FolioFileMeta, FolioItem, FolioSourceRef } from "../types.js";

const MAX_BYTES = 50 * 1024 * 1024;
export const SHA256_HEX = /^[a-f0-9]{64}$/;
const MIME: Record<string, string> = {
  ".txt": "text/plain", ".md": "text/markdown", ".csv": "text/csv",
  ".pdf": "application/pdf", ".json": "application/json", ".zip": "application/zip",
  ".png": "image/png", ".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".webp": "image/webp",
};

function stringValue(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string" || !value.trim() || value.includes("\0")) {
    throw new TypeError(`Invalid ${field}`);
  }
  return value;
}

function downloadName(name: string): string {
  const base = path.posix.basename(name.replaceAll("\\", "/")).replace(/[\x00-\x1f\x7f]/g, "").trim();
  return !base || base === "." || base === ".." ? "file" : base;
}

function mimeFor(name: string): string {
  return MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
}

function digest(bytes: Buffer): string {
  return createHash("sha256").update(bytes).digest("hex");
}

function within(root: string, file: string) {
  const relative = path.relative(root, file);
  if (relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative)) {
    throw new Error("Path escapes workspace directory");
  }
}

async function readLocal(file: string, cwd?: string) {
  if (!file || file.includes("\0") || [file, cwd ?? ""].some(p => p.split(/[\\/]/).includes(".."))) {
    throw new Error("Invalid file path");
  }
  if ((cwd !== undefined && !path.isAbsolute(cwd)) || (!cwd && !path.isAbsolute(file))) {
    throw new Error("Relative file paths require an absolute cwd");
  }
  const root = await realpath(cwd ?? path.dirname(file));
  const target = path.resolve(cwd ?? root, file);
  const canonical = await realpath(target);
  within(root, canonical);
  if (!(await stat(canonical)).isFile()) throw new Error("Expected a regular file");

  // Inspect the opened descriptor so FIFO substitution cannot block and growth cannot bypass the cap.
  const handle = await open(canonical, constants.O_RDONLY | constants.O_NONBLOCK | (constants.O_NOFOLLOW ?? 0));
  try {
    const info = await handle.stat();
    if (!info.isFile()) throw new Error("Expected a regular file");
    if (info.size > MAX_BYTES) throw new RangeError("File exceeds 50 MiB");
    const checked = await realpath(target);
    within(root, checked);
    const current = await stat(checked);
    if (checked !== canonical || info.ino !== current.ino || info.dev !== current.dev) {
      throw new Error("File path changed during read");
    }
    const buffer = Buffer.allocUnsafe(info.size + 1);
    let offset = 0;
    while (offset < buffer.length) {
      const { bytesRead } = await handle.read(buffer, offset, buffer.length - offset, null);
      if (!bytesRead) break;
      offset += bytesRead;
    }
    if (offset !== info.size) throw new Error("File size changed during read");
    return buffer.subarray(0, offset);
  } finally {
    await handle.close();
  }
}

async function blobDirectory(dataDir: string) {
  const dir = path.join(dataDir, "blobs");
  await mkdir(dir, { recursive: true, mode: 0o700 });
  if (!(await lstat(dir)).isDirectory()) throw new Error("Invalid blob directory");
  return dir;
}

function decodeBase64(value: unknown): Buffer {
  if (typeof value !== "string") throw new TypeError("Expected fileContentBase64 string");
  if (value.length > 4 * Math.ceil(MAX_BYTES / 3)) throw new RangeError("File exceeds 50 MiB");
  const bytes = Buffer.from(value, "base64");
  if (bytes.length > MAX_BYTES) throw new RangeError("File exceeds 50 MiB");
  if (bytes.toString("base64") !== value) throw new Error("Invalid base64 content");
  return bytes;
}

async function saveSnapshot(dataDir: string, bytes: Buffer): Promise<string> {
  const id = digest(bytes);
  const dir = await blobDirectory(dataDir);
  const temp = path.join(dir, `.folio-${randomUUID()}.tmp`);
  const handle = await open(temp, "wx", 0o600);
  try {
    try {
      await handle.writeFile(bytes);
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, path.join(dir, id));
    if (process.platform !== "win32") {
      const directory = await open(dir, "r");
      try { await directory.sync(); } finally { await directory.close(); }
    }
  } finally {
    await rm(temp, { force: true });
  }
  return id;
}

export async function prepareFile(
  dataDir: string, title: string, source: FolioSourceRef | undefined, params: Record<string, unknown>,
): Promise<FolioFileMeta> {
  if (params.fileMeta !== undefined &&
      (params.fileMeta === null || typeof params.fileMeta !== "object" || Array.isArray(params.fileMeta))) {
    throw new TypeError("Invalid fileMeta");
  }
  const input = (params.fileMeta ?? {}) as Record<string, unknown>;
  const absolutePath = stringValue(input.absolutePath, "absolutePath");
  const relativePath = stringValue(input.relativePath, "relativePath");
  const name = downloadName(stringValue(input.fileName, "fileName") ?? source?.filePath ?? absolutePath ?? relativePath ?? title);
  const mimeType = stringValue(input.mimeType, "mimeType") ?? mimeFor(name);
  const size = input.byteSize ?? 0;
  if (typeof size !== "number" || !Number.isSafeInteger(size) || size < 0) throw new TypeError("Invalid byteSize");
  const claimedHash = stringValue(input.sha256, "sha256")?.toLowerCase();
  if (claimedHash && !SHA256_HEX.test(claimedHash)) throw new TypeError("Invalid sha256");
  if (params.captureWorkspaceFile !== undefined && typeof params.captureWorkspaceFile !== "boolean") {
    throw new TypeError("Invalid captureWorkspaceFile");
  }
  const meta: FolioFileMeta = {
    fileName: name, mimeType, byteSize: size, hasLocalSnapshot: false,
    ...(relativePath && { relativePath }), ...(absolutePath && { absolutePath }),
    ...(claimedHash && { sha256: claimedHash }),
  };
  let bytes: Buffer;
  if (params.fileContentBase64 !== undefined) {
    bytes = decodeBase64(params.fileContentBase64);
  } else if (params.captureWorkspaceFile === true) {
    if (!source?.filePath) throw new Error("Workspace capture requires source.filePath");
    bytes = await readLocal(source.filePath, source.cwd);
  } else {
    return meta;
  }
  const id = await saveSnapshot(dataDir, bytes);
  return { ...meta, byteSize: bytes.length, sha256: id, vaultBlobId: id, hasLocalSnapshot: true };
}

export async function readFileRpc(dataDir: string, item: FolioItem | undefined, params: Record<string, unknown>) {
  if (item && item.kind !== "file" && !item.fileMeta) throw new Error("Expected an item with a file");
  const meta = item?.fileMeta;
  const file = item ? meta?.absolutePath ?? item.source?.filePath : stringValue(params.path, "path");
  let bytes: Buffer | undefined;
  let sha256: string | undefined;
  if (meta?.hasLocalSnapshot) {
    const id = meta.vaultBlobId;
    if (!id || !SHA256_HEX.test(id)) throw new Error("Invalid snapshot identifier");
    const dir = await blobDirectory(dataDir);
    const blob = path.join(dir, id);
    try {
      if (!(await lstat(blob)).isFile()) throw new Error("Invalid snapshot file");
      bytes = await readLocal(blob, dir);
      sha256 = digest(bytes);
      if (sha256 !== id) throw new Error("Snapshot integrity check failed");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT" || !file) throw error;
    }
  }
  if (!bytes) {
    if (!file) throw new Error("No file path or snapshot available");
    bytes = await readLocal(file, item ? item.source?.cwd : stringValue(params.cwd, "cwd"));
  }
  const fileName = downloadName(meta?.fileName ?? file ?? "file");
  return {
    ...(item && { id: item.id }), fileName, mimeType: meta?.mimeType ?? mimeFor(fileName),
    byteSize: bytes.length, sha256: sha256 ?? digest(bytes), contentBase64: bytes.toString("base64"),
  };
}

export async function collectBlobs(dataDir: string, remaining: readonly FolioItem[] | null) {
  const dir = await blobDirectory(dataDir);
  const entries = await readdir(dir, { withFileTypes: true });
  if (remaining === null && entries.some(entry => SHA256_HEX.test(entry.name))) {
    throw new Error("Folio items.json is missing but snapshots remain. Restore the matching index from backup.");
  }
  const live = new Set(remaining?.map(item => item.fileMeta?.vaultBlobId));
  for (const entry of entries) {
    const owned = SHA256_HEX.test(entry.name) || /^\.folio-[0-9a-f-]{36}\.tmp$/.test(entry.name);
    if (owned && !live.has(entry.name) && (entry.isFile() || entry.isSymbolicLink())) {
      await rm(path.join(dir, entry.name), { force: true });
    }
  }
}
