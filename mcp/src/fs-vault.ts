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
  isSystemPath,
  loadLivePolicy,
  normalizePolicyEntry,
  resolveSafeVaultPath,
} from './security.ts';
import type {LivePolicy} from './security.ts';
import {
  assertFrontmatterIntegrity,
  ensureFmTrailingEol,
  parseFrontmatterObject,
  stripBom,
  updateFrontmatterAst,
} from './yaml-io.ts';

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
  sha256: string;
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

interface StagedFile {
  rel: string;
  abs: string;
  beforeFp: DiskFingerprint;
  currentText: string;
  changed: boolean;
  touchedFm: boolean;
  bodyOnly: boolean;
}

/** Extra staging API handed to runOptimisticTransaction planners (in addition to the Writer). */
export interface TransactionStage {
  /** Stage a whole-text transform of one note; `existed` is false for a note that does not exist yet. */
  text(relPath: string, fn: (currentText: string, existed: boolean) => string, initText?: string): Promise<void>;
}

class StagedConflictError extends Error {
  declare readonly relPath: string;
  constructor(relPath: string) {
    super(`Conflict detected for ${relPath}`);
    this.relPath = relPath;
  }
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
  if (CLOUD_CODES.has(code) || /cloud|placeholder|offline|dataless|provider|sync|timeout/i.test(msg)) {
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
 * Gently detects real cloud sync conflict copies in the same directory
 * (e.g. "Note (1).md", "Note(2).md", "Note (conflicted copy).md", "Note 冲突副本.md")
 * without matching Tideline's legitimate numbered notes like "重复任务 2.md",
 * and without ever modifying or deleting them.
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
  const re = new RegExp(
    `^${escapeRegExp(stem)}(?:\\s*\\(\\d+\\)|\\s*\\([^)]*(?:conflict|冲突)[^)]*\\)|\\s+(?:conflicted copy|冲突副本).*?)\\.md$`,
    'i',
  );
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
  private declare booksIncluded: boolean;

  constructor(options: McpOptions, hooks: FsHooks = {}) {
    this.options = options;
    this.hooks = hooks;
    this.cache = new Map();
    this.queues = new Map();
    this.onChangeCb = null;
    this.initialized = false;
    this.undoSeq = 0;
    this.booksIncluded = false;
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

  private enqueueMany<T>(rels: string[], fn: () => Promise<T>): Promise<T> {
    const sorted = [...new Set(rels)].sort((a, b) => this.queueKey(a).localeCompare(this.queueKey(b)));
    const runAt = (idx: number): Promise<T> => {
      if (idx >= sorted.length) return fn();
      return this.enqueue(sorted[idx], () => runAt(idx + 1));
    };
    return runAt(0);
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

  private hasAllowedDescendant(dirPrefix: string): boolean {
    const prefixLower = `${normalizePolicyEntry(dirPrefix).replace(/\/+$/, '').toLowerCase()}/`;
    return this.options.allowAskReadPaths.some(entry => {
      if (isSystemPath(entry, this.options.configDir)) return false;
      const norm = normalizePolicyEntry(entry).toLowerCase();
      return norm === prefixLower || norm.startsWith(prefixLower);
    });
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
      const dirReadable = canReadByPolicy(`${relPrefix}/`, this.policy, this.options);
      if (!dirReadable && !this.hasAllowedDescendant(relPrefix)) return;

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
          if (canReadByPolicy(entryRel, this.policy, this.options)) {
            out.set(entryRel, {abs: entryAbs, mtimeMs: st.mtimeMs, size: st.size});
          }
        }
      }
    };
    walk(safeDir.abs, safeDir.rel);
  }

  private scanSingleFile(
    relFile: string,
    out: Map<string, {abs: string; mtimeMs: number; size: number}>,
    bypassAskRead = false,
  ): void {
    let safe: {rel: string; abs: string};
    try {
      safe = resolveSafeVaultPath(relFile, this.options.vaultRealpath, this.options.configDir);
    } catch {
      return;
    }
    if (!bypassAskRead && !canReadByPolicy(safe.rel, this.policy, this.options)) {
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

  private loadBufferIntoCache(rel: string, buf: Buffer, mtimeMs: number, size: number, sha256: string, isDiary: boolean): void {
    const raw = stripBom(buf.toString('utf8'));
    if (isDiary) {
      // Diary field-level minimal exposure: freeform text NEVER enters Index cache
      const sanitized = buildSanitizedDiaryForIndex(raw);
      this.cache.set(rel, {mtimeMs, size, sha256, fm: sanitized.fm, bodyText: sanitized.bodyText, isDiary: true});
      return;
    }
    let fm: Frontmatter = {};
    try {
      fm = parseFrontmatterObject(raw);
    } catch {
      // Keep tolerant empty frontmatter for index reads; live policy already handles corrupt config strictly
      fm = {};
    }
    this.cache.set(rel, {mtimeMs, size, sha256, fm, bodyText: raw, isDiary: false});
  }

  /** Adds 书籍/ to the scanned folders from the next refresh on. Only the library tools call this; the others never open a book. */
  includeBooks(): void {
    this.booksIncluded = true;
  }

  /**
   * Incremental refresh executed before every MCP tool/resource call:
   * - Never depends on fs.watch
   * - Never scans 人物/, 笔记与生活/, 归档/, 知识库/, or system dirs (潮线/季度/ is scanned for read-only quarter reviews)
   * - Scans 书籍/ only once a library tool has asked for it (includeBooks)
   * - Enforces per-path ai.askRead (including subdirs, single files, and 潮线/日程.md)
   * - Supports single-file --allow-ask-read-paths inside whitelisted business directories
   * - Verifies actual content SHA-256 on policy-allowed files so same-size/same-mtime external edits are never missed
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
    // Always load config note (policy & Tideline settings); calendar note is subject to ai.askRead
    this.scanSingleFile(FOLDERS.config, diskFiles, true);
    this.scanSingleFile(FOLDERS.calendar, diskFiles, false);

    // Whitelisted business directories (each subdirectory and file checked per-path against ai.askRead)
    const whitelistedDirs: string[] = [
      FOLDERS.tasks,
      FOLDERS.projects,
      FOLDERS.goals,
      FOLDERS.literature,
      ...this.options.zoteroFolders,
      ...(this.booksIncluded ? [FOLDERS.books] : []),
      FOLDERS.ideas,
      FOLDERS.journal,
      // Quarter reviews (read-only via get_review); per-path ai.askRead applies like every other folder
      FOLDERS.quarters,
    ];

    for (const folder of whitelistedDirs) {
      const folderReadable = canReadByPolicy(`${folder}/`, this.policy, this.options);
      if (folderReadable || this.hasAllowedDescendant(folder)) {
        this.scanDirMarkdown(folder, diskFiles);
      }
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

    // Load new or modified files (comparing SHA-256 catches same-size/same-mtime external edits)
    for (const [rel, info] of diskFiles) {
      const prev = this.cache.get(rel);
      const isDiary = rel.startsWith(`${FOLDERS.journal}/`);
      try {
        const buf = this.rawReadSync(info.abs);
        const hash = sha256Hex(buf);
        if (!prev || prev.sha256 !== hash || prev.mtimeMs !== info.mtimeMs || prev.size !== info.size) {
          this.loadBufferIntoCache(rel, buf, info.mtimeMs, info.size, hash, isDiary);
          changed.push(rel);
        }
      } catch (e) {
        process.stderr.write(`[tideline-mcp] skip unreadable note ${rel}: ${(e as Error).message}\n`);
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

  private async commitValidatedBuffer(
    rechecked: {rel: string; abs: string},
    beforeFp: DiskFingerprint,
    outBuf: Buffer,
    operation: string,
    opts: {preserveFrontmatter?: boolean} = {},
  ): Promise<FileWriteOutcome> {
    const conflictCopies = detectConflictCopies(rechecked.abs, rechecked.rel);
    const warnings = conflictCopies.map(
      c => `Detected cloud conflict copy alongside "${rechecked.rel}": "${c}" (left untouched).`,
    );

    // Pre-write YAML & frontmatter delimiter integrity check BEFORE creating undo backup or touching disk!
    assertFrontmatterIntegrity(
      rechecked.rel,
      beforeFp.existed ? beforeFp.buf.toString('utf8') : '',
      beforeFp.existed,
      outBuf.toString('utf8'),
      {preserveFrontmatter: opts.preserveFrontmatter},
    );

    // Write external undo backup before overwriting existing file
    const undoSnapshot = beforeFp.existed
      ? this.writeUndoBackup(rechecked.rel, beforeFp.buf, operation)
      : undefined;

    this.ensureParentDirsSafe(rechecked.rel);
    await this.writeWithRetry(rechecked.abs, rechecked.rel, outBuf);

    // Post-write readback verification (defense-in-depth)
    const afterFp = this.readFingerprint(rechecked.abs, rechecked.rel);
    if (!afterFp.existed || afterFp.sha256 !== sha256Hex(outBuf)) {
      throw new TidelineMcpError('IO_ERROR', `Post-write readback checksum mismatch for "${rechecked.rel}".`, {
        path: rechecked.rel,
      });
    }
    assertFrontmatterIntegrity(
      rechecked.rel,
      beforeFp.existed ? beforeFp.buf.toString('utf8') : '',
      beforeFp.existed,
      afterFp.buf.toString('utf8'),
      {preserveFrontmatter: opts.preserveFrontmatter},
    );

    // Sync cache & Index immediately
    const isDiary = rechecked.rel.startsWith(`${FOLDERS.journal}/`);
    this.loadBufferIntoCache(rechecked.rel, afterFp.buf, afterFp.mtimeMs, afterFp.size, afterFp.sha256, isDiary);
    if (this.onChangeCb) {
      await this.index.update(rechecked.rel, 'change');
    }

    return {path: rechecked.rel, changed: true, undoSnapshot, warnings};
  }

  /**
   * Safe transactional single-file modification with:
   * - per-path serial queue
   * - live policy & symlink/junction verification
   * - pre-write YAML & frontmatter delimiter integrity check (NEVER corrupts disk or creates undo backup on invalid/glued FM)
   * - optimistic concurrency lock (mtimeMs, size, sha256) with up to 2 automatic patch replays
   * - external --undo-dir rolling raw-byte snapshot before overwrite
   * - Windows iCloud Drive in-place write (zero .tmp junk) with EBUSY/EPERM/EACCES 50/150/400ms backoff
   * - post-write readback SHA-256 + YAML verification
   * - gentle cloud conflict copy warning (no false positives on "Note 2.md")
   */
  async modifyFile(
    relPath: string,
    transform: (currentText: string, existed: boolean) => {nextText: string; changed: boolean},
    opts: {operation?: string; initText?: string; preserveFrontmatter?: boolean} = {},
  ): Promise<FileWriteOutcome> {
    const safe = resolveSafeVaultPath(relPath, this.options.vaultRealpath, this.options.configDir);
    return this.enqueue(safe.rel, async () => {
      for (let attempt = 0; attempt <= MAX_CONFLICT_REPLAYS; attempt++) {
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

        const cleanNext = stripBom(nextText);
        // Pre-write YAML & frontmatter integrity validation in memory BEFORE conflicts, backup, or disk write
        assertFrontmatterIntegrity(
          rechecked.rel,
          beforeFp.existed ? beforeFp.buf.toString('utf8') : '',
          beforeFp.existed,
          cleanNext,
          {preserveFrontmatter: opts.preserveFrontmatter},
        );

        const outBuf = Buffer.from(cleanNext, 'utf8');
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

        return this.commitValidatedBuffer(rechecked, beforeFp, outBuf, opts.operation || 'write', {
          preserveFrontmatter: opts.preserveFrontmatter,
        });
      }

      throw new TidelineMcpError('CONFLICT_RETRY', `Write conflict exhausted for "${safe.rel}".`, {
        path: safe.rel,
        retries: MAX_CONFLICT_REPLAYS,
      });
    });
  }

  /**
   * Multi-file optimistic transaction runner (used by update_project, complete_task, upsert_goal, convert_idea & update_library_item):
   * 1. Refreshes Index from latest disk content (SHA-256 verified) on EVERY attempt.
   * 2. Executes planBuilder against an in-memory staging Writer (zero disk writes during planning).
   * 3. Runs full all-target preflight (resolveSafeVaultPath + assertCanWrite + YAML check) BEFORE writing ANY file.
   * 4. Acquires per-path queues in deterministic order, verifies ALL disk fingerprints before the first write,
   *    and if any concurrent external edit occurred, replays from step 1 (rebuilding Model from fresh disk!)
   *    up to MAX_CONFLICT_REPLAYS times before returning CONFLICT_RETRY.
   */
  async runOptimisticTransaction<T>(
    operation: string,
    planBuilder: (writer: Writer, errors: TidelineMcpError[], stage: TransactionStage) => Promise<T>,
  ): Promise<{result: T; outcomes: FileWriteOutcome[]}> {
    for (let attempt = 0; attempt <= MAX_CONFLICT_REPLAYS; attempt++) {
      await this.refresh();

      const staged = new Map<string, StagedFile>();
      const errors: TidelineMcpError[] = [];

      const getOrStage = (relPath: string, initText = ''): StagedFile => {
        const safe = resolveSafeVaultPath(relPath, this.options.vaultRealpath, this.options.configDir);
        const existing = staged.get(safe.rel);
        if (existing) return existing;
        const fp = this.readFingerprint(safe.abs, safe.rel);
        const entry: StagedFile = {
          rel: safe.rel,
          abs: safe.abs,
          beforeFp: fp,
          currentText: fp.existed ? stripBom(fp.buf.toString('utf8')) : initText,
          changed: false,
          touchedFm: false,
          bodyOnly: false,
        };
        staged.set(safe.rel, entry);
        return entry;
      };

      const stagingWriter: Writer = {
        exists: p => {
          try {
            const safe = resolveSafeVaultPath(p, this.options.vaultRealpath, this.options.configDir);
            const st = staged.get(safe.rel);
            if (st) return st.beforeFp.existed || st.changed;
            return this.existsSafe(safe.rel);
          } catch {
            return false;
          }
        },
        create: async (p, text) => {
          try {
            const entry = getOrStage(p, text);
            if (!entry.beforeFp.existed && !entry.changed) {
              entry.currentText = stripBom(text);
              entry.changed = true;
            }
            return entry;
          } catch (e) {
            if (e instanceof TidelineMcpError) errors.push(e);
            throw e;
          }
        },
        frontmatter: async (p, fn, init = '---\n---\n') => {
          try {
            const entry = getOrStage(p, init);
            const base = entry.beforeFp.existed || entry.changed ? entry.currentText : init;
            const updated = updateFrontmatterAst(base, fn);
            if (updated.changed || !entry.beforeFp.existed) {
              entry.currentText = updated.text;
              entry.changed = true;
              entry.touchedFm = true;
              entry.bodyOnly = false;
            }
          } catch (e) {
            if (e instanceof TidelineMcpError) errors.push(e);
            throw e;
          }
        },
        body: async (p, fn, init = '') => {
          try {
            const entry = getOrStage(p, init);
            const base = entry.beforeFp.existed || entry.changed ? entry.currentText : init;
            const safeBase = ensureFmTrailingEol(base);
            const next = fn(safeBase);
            if (next !== safeBase || !entry.beforeFp.existed) {
              entry.currentText = stripBom(next);
              entry.changed = true;
              if (!entry.touchedFm) entry.bodyOnly = true;
            }
          } catch (e) {
            if (e instanceof TidelineMcpError) errors.push(e);
            throw e;
          }
        },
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

      // Raw-text staging for AST-level edits (e.g. delta-merging one list key) that the Writer API cannot express.
      // Staged like a frontmatter write, so the full YAML/delimiter integrity preflight applies.
      const stage: TransactionStage = {
        text: async (p, fn, init = '') => {
          try {
            const entry = getOrStage(p, init);
            const existed = entry.beforeFp.existed || entry.changed;
            const base = existed ? entry.currentText : init;
            const next = stripBom(fn(base, existed));
            if (next !== base || !entry.beforeFp.existed) {
              entry.currentText = next;
              entry.changed = true;
              entry.touchedFm = true;
              entry.bodyOnly = false;
            }
          } catch (e) {
            if (e instanceof TidelineMcpError) errors.push(e);
            throw e;
          }
        },
      };

      const result = await planBuilder(stagingWriter, errors, stage);

      // Filter strictly to files whose final bytes actually differ (or newly created)
      const pending: Array<{entry: StagedFile; outBuf: Buffer}> = [];
      for (const entry of staged.values()) {
        if (!entry.changed) continue;
        const cleanNext = stripBom(entry.currentText);
        const outBuf = Buffer.from(cleanNext, 'utf8');
        if (entry.beforeFp.existed && sha256Hex(outBuf) === entry.beforeFp.sha256) continue;
        pending.push({entry, outBuf});
      }

      if (pending.length === 0) {
        return {result, outcomes: []};
      }

      // G2 ALL-TARGET PREFLIGHT: validate EVERY target BEFORE touching ANY file on disk!
      this.policy = loadLivePolicy(this.options.vaultRealpath, this.options.configDir);
      const validatedTargets: Array<{rechecked: {rel: string; abs: string}; entry: StagedFile; outBuf: Buffer}> = [];
      for (const {entry, outBuf} of pending) {
        const rechecked = resolveSafeVaultPath(entry.rel, this.options.vaultRealpath, this.options.configDir);
        assertCanWrite(rechecked.rel, this.policy, this.options);
        assertFrontmatterIntegrity(
          rechecked.rel,
          entry.beforeFp.existed ? entry.beforeFp.buf.toString('utf8') : '',
          entry.beforeFp.existed,
          outBuf.toString('utf8'),
          {preserveFrontmatter: entry.bodyOnly},
        );
        validatedTargets.push({rechecked, entry, outBuf});
      }

      try {
        const outcomes = await this.enqueueMany(
          validatedTargets.map(t => t.rechecked.rel),
          async () => {
            // Re-verify live policy & ALL fingerprints BEFORE writing the first file
            this.policy = loadLivePolicy(this.options.vaultRealpath, this.options.configDir);
            for (const t of validatedTargets) {
              assertCanWrite(t.rechecked.rel, this.policy, this.options);
              if (this.hooks.beforeCommitWrite) {
                this.hooks.beforeCommitWrite(t.rechecked.rel, attempt);
              }
              const verifyFp = this.readFingerprint(t.rechecked.abs, t.rechecked.rel);
              const sameDisk =
                verifyFp.existed === t.entry.beforeFp.existed &&
                verifyFp.mtimeMs === t.entry.beforeFp.mtimeMs &&
                verifyFp.size === t.entry.beforeFp.size &&
                verifyFp.sha256 === t.entry.beforeFp.sha256;
              if (!sameDisk) {
                throw new StagedConflictError(t.rechecked.rel);
              }
            }

            const committed: FileWriteOutcome[] = [];
            for (const t of validatedTargets) {
              const out = await this.commitValidatedBuffer(t.rechecked, t.entry.beforeFp, t.outBuf, operation, {
                preserveFrontmatter: t.entry.bodyOnly,
              });
              committed.push(out);
            }
            return committed;
          },
        );
        return {result, outcomes};
      } catch (e) {
        if (e instanceof StagedConflictError) {
          if (attempt < MAX_CONFLICT_REPLAYS) {
            continue;
          }
          throw new TidelineMcpError(
            'CONFLICT_RETRY',
            `Concurrent external modification detected for "${e.relPath}"; aborted after ${MAX_CONFLICT_REPLAYS} automatic retries to prevent overwriting external edits.`,
            {path: e.relPath, retries: MAX_CONFLICT_REPLAYS},
          );
        }
        throw e;
      }
    }

    throw new TidelineMcpError('CONFLICT_RETRY', `Transaction conflict exhausted for "${operation}".`, {
      operation,
      retries: MAX_CONFLICT_REPLAYS,
    });
  }

  /**
   * Creates a Writer compatible with src/data/write.ts while capturing
   * undo snapshots, warnings, and structured errors for the current operation.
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
              const safeBase = ensureFmTrailingEol(base);
              const nextText = fn(safeBase);
              if (nextText === safeBase && existed) {
                return {nextText: cur, changed: false};
              }
              return {nextText: nextText, changed: nextText !== base || !existed};
            },
            {operation: `${operation}:body`, initText: init, preserveFrontmatter: true},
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
