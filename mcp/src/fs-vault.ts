import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {FOLDERS, Index} from '../../src/data/index.ts';
import type {ChangeKind, Frontmatter, IndexSource, Writer} from '../../src/data/types.ts';
import {assertSafeUndoDir, TidelineMcpError} from './config.ts';
import type {McpOptions} from './config.ts';
import {buildSanitizedDiaryForIndex} from './diary.ts';
import {
  assertCanRead,
  assertCanWrite,
  canReadByPolicy,
  loadLivePolicy,
  resolveSafeVaultPath,
} from './security.ts';
import type {LivePolicy} from './security.ts';
import {parseFrontmatterObject, stripBom, updateFrontmatterAst} from './yaml-io.ts';

const BUSY_CODES = new Set(['EBUSY', 'EPERM', 'EACCES']);
const CLOUD_CODES = new Set(['ETIMEDOUT', 'EIO', 'EAGAIN', 'ENXIO', 'EHOSTUNREACH', 'ECANCELED', 'ECONNRESET']);
const DEFAULT_RETRY_DELAYS = [50, 150, 400];
const MAX_CONFLICT_REPLAYS = 2;
const MAX_UNDO_SNAPSHOTS = 200;

export interface UndoSnapshotInfo {
  originalPath: string;
  snapshotPath: string;
  metaPath: string;
  sha256: string;
  size: number;
  timestamp: string;
}

export interface FileWriteOutcome {
  path: string;
  changed: boolean;
  undoSnapshot?: UndoSnapshotInfo;
  warnings: string[];
}

export interface FsHooks {
  writeFileSync?: (absPath: string, data: Buffer) => void;
  readFileSync?: (absPath: string) => Buffer;
  beforeCommitWrite?: (relPath: string, attempt: number) => void;
  retryDelaysMs?: number[];
}

interface CacheEntry {
  mtimeMs: number;
  size: number;
  fm: Frontmatter;
  bodyText: string;
  isDiary: boolean;
}

interface DiskFingerprint {
  existed: boolean;
  mtimeMs: number;
  size: number;
  sha256: string;
  buf: Buffer;
}

function sha256Hex(buf: Buffer): string {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

function classifyFsError(err: unknown, relPath: string, op: string): TidelineMcpError {
  if (err instanceof TidelineMcpError) return err;
  const e = err as NodeJS.ErrnoException;
  const code = String(e?.code || '');
  const msg = String(e?.message || err);
  if (
    CLOUD_CODES.has(code) ||
    /cloud|placeholder|offline|dataless|provider|sync|timeout/i.test(msg)
  ) {
    return new TidelineMcpError(
      'CLOUD_PLACEHOLDER_UNAVAILABLE',
      `Cloud file unavailable during ${op} for "${relPath}" (${code || 'cloud error'}): ${msg}`,
      {path: relPath, errno: code},
    );
  }
  return new TidelineMcpError('IO_ERROR', `Filesystem error during ${op} for "${relPath}" (${code || 'unknown'}): ${msg}`, {
    path: relPath,
    errno: code,
  });
}

function escapeRegExp(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Gently detects iCloud Drive / sync conflict copies in the same directory
 * (e.g. "Note (1).md", "Note(2).md", "Note 2.md", "Note (conflicted copy).md")
 * without ever modifying or deleting them.
 */
export function detectConflictCopies(absFilePath: string, relFilePath: string): string[] {
  const dir = path.dirname(absFilePath);
  const ext = path.extname(absFilePath);
  const stem = path.basename(absFilePath, ext);
  if (!stem || ext.toLowerCase() !== '.md') return [];
  let names: string[];
  try {
    names = fs.readdirSync(dir);
  } catch {
    return [];
  }
  const re = new RegExp(`^${escapeRegExp(stem)}(?:\\s*\\(\\d+\\)|\\s+\\d+|\\s+\\([^)]*conflict[^)]*\\))\\.md$`, 'i');
  const relDir = path.posix.dirname(relFilePath.replace(/\\/g, '/'));
  const found: string[] = [];
  for (const name of names) {
    if (re.test(name)) {
      found.push(relDir && relDir !== '.' ? `${relDir}/${name}` : name);
    }
  }
  return found.sort();
}

export class VaultManager {
  declare readonly options: McpOptions;
  declare readonly index: Index;
  declare policy: LivePolicy;
  private declare readonly cache: Map<string, CacheEntry>;
  private declare readonly queues: Map<string, Promise<unknown>>;
  private declare readonly hooks: FsHooks;
  private declare onChangeCb: ((rel: string, change: ChangeKind) => void) | null;
  private declare initialized: boolean;
  private declare undoSeq: number;

  constructor(options: McpOptions, hooks: FsHooks = {}) {
    this.options = options;
    this.hooks = hooks;
    this.cache = new Map();
    this.queues = new Map();
    this.onChangeCb = null;
    this.initialized = false;
    this.undoSeq = 0;
    this.policy = loadLivePolicy(options.vaultRealpath, options.configDir);

    const source: IndexSource = {
      configDir: options.configDir,
      files: () => [...this.cache.keys()].map(p => ({path: p})),
      frontmatter: p => this.cache.get(p)?.fm ?? null,
      read: async p => this.cache.get(p)?.bodyText ?? '',
      onChange: cb => {
        this.onChangeCb = cb;
        return () => {
          this.onChangeCb = null;
        };
      },
    };
    this.index = new Index(source);
  }

  private queueKey(rel: string): string {
    const norm = rel.replace(/\\/g, '/');
    return process.platform === 'win32' ? norm.toLowerCase() : norm;
  }

  enqueue<T>(rel: string, fn: () => Promise<T>): Promise<T> {
    const key = this.queueKey(rel);
    const prev = this.queues.get(key) || Promise.resolve();
    const next = prev.catch(() => undefined).then(fn);
    this.queues.set(key, next);
    const cleanup = () => {
      if (this.queues.get(key) === next) this.queues.delete(key);
    };
    next.then(cleanup, cleanup);
    return next;
  }

  private rawReadSync(absPath: string): Buffer {
    return this.hooks.readFileSync ? this.hooks.readFileSync(absPath) : fs.readFileSync(absPath);
  }

  private rawWriteSync(absPath: string, data: Buffer): void {
    if (this.hooks.writeFileSync) this.hooks.writeFileSync(absPath, data);
    else fs.writeFileSync(absPath, data);
  }

  private readFingerprint(absPath: string, relPath: string): DiskFingerprint {
    let st: fs.Stats;
    try {
      st = fs.lstatSync(absPath);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        return {existed: false, mtimeMs: 0, size: 0, sha256: '', buf: Buffer.alloc(0)};
      }
      throw classifyFsError(e, relPath, 'stat');
    }
    if (st.isSymbolicLink()) {
      throw new TidelineMcpError('SYMLINK_DENIED', `Refusing to access symlink or junction: ${relPath}`, {path: relPath});
    }
    if (!st.isFile()) {
      throw new TidelineMcpError('IO_ERROR', `Expected regular file at "${relPath}".`, {path: relPath});
    }
    let buf: Buffer;
    try {
      buf = this.rawReadSync(absPath);
    } catch (e) {
      throw classifyFsError(e, relPath, 'read');
    }
    return {existed: true, mtimeMs: st.mtimeMs, size: st.size, sha256: sha256Hex(buf), buf};
  }

  private async writeWithRetry(absPath: string, relPath: string, data: Buffer): Promise<void> {
    const delays = this.hooks.retryDelaysMs ?? DEFAULT_RETRY_DELAYS;
    let lastErr: unknown;
    for (let i = 0; i <= delays.length; i++) {
      try {
        this.rawWriteSync(absPath, data);
        return;
      } catch (e) {
        lastErr = e;
        const code = String((e as NodeJS.ErrnoException)?.code || '');
        if (BUSY_CODES.has(code)) {
          if (i < delays.length) {
            await sleep(delays[i]);
            continue;
          }
          throw new TidelineMcpError(
            'IO_BUSY_EXHAUSTED',
            `File remained locked (${code}) after ${delays.length + 1} write attempts: "${relPath}".`,
            {path: relPath, errno: code, attempts: delays.length + 1},
          );
        }
        throw classifyFsError(e, relPath, 'write');
      }
    }
    throw classifyFsError(lastErr, relPath, 'write');
  }

  private writeUndoBackup(relPath: string, originalBuf: Buffer, operation: string): UndoSnapshotInfo | undefined {
    const undoDir = this.options.undoDir;
    if (!undoDir) return undefined;
    // Re-validate before every backup write in case of runtime symlink/junction swap
    const safeUndoDir = assertSafeUndoDir(undoDir, this.options.vaultRealpath);
    fs.mkdirSync(safeUndoDir, {recursive: true});

    const now = new Date();
    const stamp = now.toISOString().replace(/[:.]/g, '-');
    const seq = String(++this.undoSeq).padStart(4, '0');
    const safeTag = relPath.replace(/[^a-zA-Z0-9\u4e00-\u9fff_-]/g, '_').slice(0, 60);
    const baseName = `${stamp}_${seq}_${safeTag}`;
    const snapshotPath = path.join(safeUndoDir, `${baseName}.bak`);
    const metaPath = path.join(safeUndoDir, `${baseName}.meta.json`);
    const sha256 = sha256Hex(originalBuf);

    fs.writeFileSync(snapshotPath, originalBuf);
    const meta = {
      originalPath: relPath,
      snapshotFile: path.basename(snapshotPath),
      sha256,
      size: originalBuf.length,
      timestamp: now.toISOString(),
      operation,
    };
    fs.writeFileSync(metaPath, JSON.stringify(meta, null, 2) + '\n', 'utf8');
    this.pruneUndoDir(safeUndoDir);

    return {
      originalPath: relPath,
      snapshotPath,
      metaPath,
      sha256,
      size: originalBuf.length,
      timestamp: meta.timestamp,
    };
  }

  private pruneUndoDir(safeUndoDir: string): void {
    try {
      const metas = fs.readdirSync(safeUndoDir).filter(f => f.endsWith('.meta.json')).sort();
      if (metas.length <= MAX_UNDO_SNAPSHOTS) return;
      const excess = metas.slice(0, metas.length - MAX_UNDO_SNAPSHOTS);
      for (const metaFile of excess) {
        const metaFull = path.join(safeUndoDir, metaFile);
        const bakFull = path.join(safeUndoDir, metaFile.replace(/\.meta\.json$/, '.bak'));
        try { fs.unlinkSync(metaFull); } catch { /* ignore */ }
        try { fs.unlinkSync(bakFull); } catch { /* ignore */ }
      }
    } catch {
      // Non-fatal cleanup error
    }
  }

  private ensureParentDirsSafe(relPath: string): void {
    const dirRel = path.posix.dirname(relPath.replace(/\\/g, '/'));
    if (!dirRel || dirRel === '.') return;
    // Validate every existing parent component isn't a symlink/junction
    const safeDir = resolveSafeVaultPath(dirRel, this.options.vaultRealpath, this.options.configDir);
    fs.mkdirSync(safeDir.abs, {recursive: true});
    // Re-verify post-creation
    resolveSafeVaultPath(relPath, this.options.vaultRealpath, this.options.configDir);
  }

  private scanDirMarkdown(folderRel: string, out: Map<string, {abs: string; mtimeMs: number; size: number}>): void {
    let safeDir: {rel: string; abs: string};
    try {
      safeDir = resolveSafeVaultPath(folderRel, this.options.vaultRealpath, this.options.configDir);
    } catch {
      return;
    }
    let dirStat: fs.Stats;
    try {
      dirStat = fs.lstatSync(safeDir.abs);
    } catch {
      return;
    }
    if (dirStat.isSymbolicLink() || !dirStat.isDirectory()) return;

    const walk = (absDir: string, relPrefix: string): void => {
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(absDir, {withFileTypes: true});
      } catch {
        return;
      }
      for (const entry of entries) {
        const entryRel = `${relPrefix}/${entry.name}`;
        const entryAbs = path.join(absDir, entry.name);
        let st: fs.Stats;
        try {
          st = fs.lstatSync(entryAbs);
        } catch {
          continue;
        }
        // Never traverse symlinks or NTFS junctions
        if (st.isSymbolicLink()) continue;
        if (st.isDirectory()) {
          walk(entryAbs, entryRel);
        } else if (st.isFile() && entry.name.endsWith('.md')) {
          out.set(entryRel, {abs: entryAbs, mtimeMs: st.mtimeMs, size: st.size});
        }
      }
    };
    walk(safeDir.abs, safeDir.rel);
  }

  private scanSingleFile(relFile: string, out: Map<string, {abs: string; mtimeMs: number; size: number}>): void {
    let safe: {rel: string; abs: string};
    try {
      safe = resolveSafeVaultPath(relFile, this.options.vaultRealpath, this.options.configDir);
    } catch {
      return;
    }
    try {
      const st = fs.lstatSync(safe.abs);
      if (!st.isSymbolicLink() && st.isFile()) {
        out.set(safe.rel, {abs: safe.abs, mtimeMs: st.mtimeMs, size: st.size});
      }
    } catch {
      // Missing optional file
    }
  }

  private loadEntryIntoCache(rel: string, abs: string, mtimeMs: number, size: number, isDiary: boolean): void {
    const raw = stripBom(this.rawReadSync(abs).toString('utf8'));
    if (isDiary) {
      // Diary field-level minimal exposure: freeform text NEVER enters Index cache
      const sanitized = buildSanitizedDiaryForIndex(raw);
      this.cache.set(rel, {mtimeMs, size, fm: sanitized.fm, bodyText: sanitized.bodyText, isDiary: true});
      return;
    }
    let fm: Frontmatter = {};
    try {
      fm = parseFrontmatterObject(raw);
    } catch {
      // Keep tolerant empty frontmatter for index reads; live policy already handles corrupt config strictly
      fm = {};
    }
    this.cache.set(rel, {mtimeMs, size, fm, bodyText: raw, isDiary: false});
  }

  /**
   * Lightweight incremental stat(mtimeMs, size) refresh executed before every MCP tool/resource call.
   * Never depends on fs.watch; never scans 人物/, 书籍/, 笔记与生活/, 归档/, 知识库/, or system dirs.
   */
  async refresh(): Promise<void> {
    this.policy = loadLivePolicy(this.options.vaultRealpath, this.options.configDir);
    if (this.policy.degraded && this.policy.warning) {
      process.stderr.write(`[tideline-mcp] policy warning: ${this.policy.warning}\n`);
    }

    if (!this.initialized) {
      if (this.options.zoteroFolders.length) {
        await this.index.setZoteroFolders(this.options.zoteroFolders);
      }
    }

    const diskFiles = new Map<string, {abs: string; mtimeMs: number; size: number}>();
    // Always scan config & manual calendar (if present)
    this.scanSingleFile(FOLDERS.config, diskFiles);
    this.scanSingleFile(FOLDERS.calendar, diskFiles);

    // Core MVP business directories (subject to askRead check)
    const dirsToScan: string[] = [FOLDERS.tasks, FOLDERS.projects, FOLDERS.goals];
    // Literature & Zotero (needed for update_project bidirectional sync)
    if (canReadByPolicy(`${FOLDERS.literature}/`, this.policy, this.options)) {
      dirsToScan.push(FOLDERS.literature);
    }
    for (const zf of this.options.zoteroFolders) {
      if (canReadByPolicy(`${zf}/`, this.policy, this.options)) {
        dirsToScan.push(zf);
      }
    }
    // Ideas (needed only for update_project one-way link resolution; never exposed by MVP tools)
    if (canReadByPolicy(`${FOLDERS.ideas}/`, this.policy, this.options)) {
      dirsToScan.push(FOLDERS.ideas);
    }
    // Journal: ONLY scan if explicitly permitted by policy + --allow-ask-read-paths
    const diaryAllowed = canReadByPolicy(`${FOLDERS.journal}/`, this.policy, this.options);
    if (diaryAllowed) {
      dirsToScan.push(FOLDERS.journal);
    }

    for (const folder of dirsToScan) {
      if (folder !== FOLDERS.journal && !canReadByPolicy(`${folder}/`, this.policy, this.options)) {
        continue;
      }
      this.scanDirMarkdown(folder, diskFiles);
    }

    const changed: string[] = [];
    const deleted: string[] = [];

    // Drop deleted or newly-disallowed files from cache
    for (const rel of [...this.cache.keys()]) {
      if (!diskFiles.has(rel)) {
        this.cache.delete(rel);
        deleted.push(rel);
      }
    }

    // Load new or modified files
    for (const [rel, info] of diskFiles) {
      const prev = this.cache.get(rel);
      const isDiary = rel.startsWith(`${FOLDERS.journal}/`);
      if (!prev || prev.mtimeMs !== info.mtimeMs || prev.size !== info.size) {
        try {
          this.loadEntryIntoCache(rel, info.abs, info.mtimeMs, info.size, isDiary);
          changed.push(rel);
        } catch (e) {
          process.stderr.write(`[tideline-mcp] skip unreadable note ${rel}: ${(e as Error).message}\n`);
        }
      }
    }

    if (!this.initialized) {
      await this.index.build();
      this.initialized = true;
      return;
    }

    for (const rel of deleted) {
      if (rel === FOLDERS.config) {
        this.index.config = this.index.parseConfig({});
      } else if (rel === FOLDERS.calendar) {
        this.index.noteEvents = [];
      } else {
        await this.index.update(rel, 'delete');
      }
    }
    for (const rel of changed) {
      await this.index.update(rel, 'change');
    }
  }

  /**
   * Direct safe raw read (used for diary structured read/write, calendar, etc.).
   */
  readRawNote(relPath: string): {rel: string; abs: string; text: string; existed: boolean} {
    const safe = resolveSafeVaultPath(relPath, this.options.vaultRealpath, this.options.configDir);
    assertCanRead(safe.rel, this.policy, this.options);
    const fp = this.readFingerprint(safe.abs, safe.rel);
    return {
      rel: safe.rel,
      abs: safe.abs,
      text: fp.existed ? stripBom(fp.buf.toString('utf8')) : '',
      existed: fp.existed,
    };
  }

  existsSafe(relPath: string): boolean {
    try {
      const safe = resolveSafeVaultPath(relPath, this.options.vaultRealpath, this.options.configDir);
      const st = fs.lstatSync(safe.abs);
      return !st.isSymbolicLink() && st.isFile();
    } catch {
      return false;
    }
  }

  /**
   * Safe transactional file modification with:
   * - per-path serial queue
   * - live policy & symlink/junction verification
   * - optimistic concurrency lock (mtimeMs, size, sha256) with up to 2 automatic patch replays
   * - external --undo-dir rolling raw-byte snapshot before overwrite
   * - Windows iCloud Drive in-place write (zero .tmp junk) with EBUSY/EPERM/EACCES 50/150/400ms backoff
   * - post-write readback SHA-256 + YAML verification
   * - gentle iCloud conflict copy warning
   */
  async modifyFile(
    relPath: string,
    transform: (currentText: string, existed: boolean) => {nextText: string; changed: boolean},
    opts: {operation?: string; initText?: string} = {},
  ): Promise<FileWriteOutcome> {
    const safe = resolveSafeVaultPath(relPath, this.options.vaultRealpath, this.options.configDir);
    return this.enqueue(safe.rel, async () => {
      for (let attempt = 0; attempt <= MAX_CONFLICT_REPLAYS; attempt++) {
        // Re-check physical safety & live policy on every attempt
        const rechecked = resolveSafeVaultPath(safe.rel, this.options.vaultRealpath, this.options.configDir);
        this.policy = loadLivePolicy(this.options.vaultRealpath, this.options.configDir);
        assertCanWrite(rechecked.rel, this.policy, this.options);

        const beforeFp = this.readFingerprint(rechecked.abs, rechecked.rel);
        const currentText = beforeFp.existed ? stripBom(beforeFp.buf.toString('utf8')) : (opts.initText ?? '');

        const {nextText, changed} = transform(currentText, beforeFp.existed);
        const conflictCopies = detectConflictCopies(rechecked.abs, rechecked.rel);
        const warnings = conflictCopies.map(
          c => `Detected cloud conflict copy alongside "${rechecked.rel}": "${c}" (left untouched).`,
        );

        if (!changed && beforeFp.existed) {
          return {path: rechecked.rel, changed: false, warnings};
        }

        const outBuf = Buffer.from(stripBom(nextText), 'utf8');
        if (beforeFp.existed && sha256Hex(outBuf) === beforeFp.sha256) {
          return {path: rechecked.rel, changed: false, warnings};
        }

        // Optional deterministic test hook to simulate concurrent external edit before commit
        if (this.hooks.beforeCommitWrite) {
          this.hooks.beforeCommitWrite(rechecked.rel, attempt);
        }

        // Optimistic lock verification right before writing
        const verifyFp = this.readFingerprint(rechecked.abs, rechecked.rel);
        const sameDisk =
          verifyFp.existed === beforeFp.existed &&
          verifyFp.mtimeMs === beforeFp.mtimeMs &&
          verifyFp.size === beforeFp.size &&
          verifyFp.sha256 === beforeFp.sha256;

        if (!sameDisk) {
          if (attempt < MAX_CONFLICT_REPLAYS) {
            continue;
          }
          throw new TidelineMcpError(
            'CONFLICT_RETRY',
            `Concurrent external modification detected for "${rechecked.rel}"; aborted after ${MAX_CONFLICT_REPLAYS} automatic retries to prevent overwriting external edits.`,
            {path: rechecked.rel, retries: MAX_CONFLICT_REPLAYS},
          );
        }

        // Write external undo backup before overwriting existing file
        const undoSnapshot = beforeFp.existed
          ? this.writeUndoBackup(rechecked.rel, beforeFp.buf, opts.operation || 'write')
          : undefined;

        this.ensureParentDirsSafe(rechecked.rel);
        await this.writeWithRetry(rechecked.abs, rechecked.rel, outBuf);

        // Post-write readback verification
        const afterFp = this.readFingerprint(rechecked.abs, rechecked.rel);
        if (!afterFp.existed || afterFp.sha256 !== sha256Hex(outBuf)) {
          throw new TidelineMcpError(
            'IO_ERROR',
            `Post-write readback checksum mismatch for "${rechecked.rel}".`,
            {path: rechecked.rel},
          );
        }
        // Verify YAML validity if note has frontmatter
        parseFrontmatterObject(afterFp.buf.toString('utf8'));

        // Sync cache & Index immediately
        const isDiary = rechecked.rel.startsWith(`${FOLDERS.journal}/`);
        this.loadEntryIntoCache(rechecked.rel, rechecked.abs, afterFp.mtimeMs, afterFp.size, isDiary);
        if (this.onChangeCb) {
          await this.index.update(rechecked.rel, 'change');
        }

        return {path: rechecked.rel, changed: true, undoSnapshot, warnings};
      }

      throw new TidelineMcpError('CONFLICT_RETRY', `Write conflict exhausted for "${safe.rel}".`, {
        path: safe.rel,
        retries: MAX_CONFLICT_REPLAYS,
      });
    });
  }

  /**
   * Creates a Writer compatible with src/data/write.ts & src/data/persist.ts while capturing
   * undo snapshots and cloud conflict warnings for the current operation.
   */
  createTransactionWriter(operation: string): {
    writer: Writer;
    outcomes: FileWriteOutcome[];
    errors: TidelineMcpError[];
  } {
    const outcomes: FileWriteOutcome[] = [];
    const errors: TidelineMcpError[] = [];
    const record = (res: FileWriteOutcome) => {
      outcomes.push(res);
    };
    const capture = async <T>(fn: () => Promise<T>): Promise<T> => {
      try {
        return await fn();
      } catch (e) {
        if (e instanceof TidelineMcpError) errors.push(e);
        throw e;
      }
    };

    const writer: Writer = {
      exists: p => this.existsSafe(p),
      create: async (p, text) =>
        capture(async () => {
          const res = await this.modifyFile(
            p,
            (cur, existed) => (existed ? {nextText: cur, changed: false} : {nextText: text, changed: true}),
            {operation: `${operation}:create`},
          );
          record(res);
          return res;
        }),
      frontmatter: async (p, fn, init = '---\n---\n') =>
        capture(async () => {
          const res = await this.modifyFile(
            p,
            (cur, existed) => {
              const base = existed ? cur : init;
              const updated = updateFrontmatterAst(base, fn);
              return {nextText: updated.text, changed: updated.changed || !existed};
            },
            {operation: `${operation}:frontmatter`, initText: init},
          );
          record(res);
        }),
      body: async (p, fn, init = '') =>
        capture(async () => {
          const res = await this.modifyFile(
            p,
            (cur, existed) => {
              const base = existed ? cur : init;
              const nextText = fn(base);
              return {nextText, changed: nextText !== base || !existed};
            },
            {operation: `${operation}:body`, initText: init},
          );
          record(res);
        }),
      rename: async () => {
        const err = new TidelineMcpError(
          'INVALID_OPERATION',
          'Renaming note filenames via MCP is disabled to preserve vault-wide wikilinks.',
        );
        errors.push(err);
        throw err;
      },
      trash: async () => {
        const err = new TidelineMcpError(
          'INVALID_OPERATION',
          'Physical file deletion via MCP is disabled; use logical status (cancelled / archived) instead.',
        );
        errors.push(err);
        throw err;
      },
    };

    return {writer, outcomes, errors};
  }
}
