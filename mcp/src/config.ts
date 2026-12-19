import fs from 'node:fs';
import path from 'node:path';

export type McpErrorCode =
  | 'INVALID_ARGUMENTS'
  | 'INVALID_VAULT'
  | 'INVALID_CONFIG_DIR'
  | 'INVALID_UNDO_DIR'
  | 'READ_ONLY_DENIED'
  | 'SYSTEM_DIR_DENIED'
  | 'PATH_ESCAPE_DENIED'
  | 'SYMLINK_DENIED'
  | 'DIRECTORY_NOT_ALLOWED'
  | 'POLICY_NO_WRITE_DENIED'
  | 'POLICY_ASK_READ_DENIED'
  | 'PROTOTYPE_POLLUTION_DENIED'
  | 'NOT_FOUND'
  | 'CONFLICT_RETRY'
  | 'IO_BUSY_EXHAUSTED'
  | 'CLOUD_PLACEHOLDER_UNAVAILABLE'
  | 'IO_ERROR'
  | 'INVALID_YAML'
  | 'INVALID_OPERATION';

export class TidelineMcpError extends Error {
  declare readonly code: McpErrorCode;
  declare readonly details?: Record<string, unknown>;

  constructor(code: McpErrorCode, message: string, details?: Record<string, unknown>) {
    super(message);
    this.name = 'TidelineMcpError';
    this.code = code;
    this.details = details;
  }
}

export interface McpOptions {
  vaultPath: string;
  vaultRealpath: string;
  readOnly: boolean;
  configDir: string;
  allowAskReadPaths: string[];
  undoDir: string | null;
  zoteroFolders: string[];
}

export type CliParseResult =
  | {help: true; usage: string}
  | {help: false; options: McpOptions};

export const CLI_USAGE = `Tideline MCP Server (stdio)

Usage:
  node tideline-mcp.mjs --vault <path> [options]

Options:
  --vault <path>                  Path to Tideline Obsidian vault (or env TIDELINE_VAULT) [required]
  --read-only                     Expose only read-only tools/resources and deny all disk writes
  --config-dir <name>             Obsidian config directory name (default: .obsidian; or TIDELINE_CONFIG_DIR)
  --allow-ask-read-paths <csv>    Comma-separated relative prefixes allowed from ai.askRead (e.g. 日记/)
                                  (or env TIDELINE_ALLOW_ASK_READ_PATHS). Never overrides system dirs or ai.noWrite.
  --undo-dir <path>               External directory (strictly outside vault) for pre-write rolling byte backups
                                  (or env TIDELINE_UNDO_DIR)
  --zotero-folders <csv>          Comma-separated relative Zotero literature folders inside vault
                                  (or env TIDELINE_ZOTERO_FOLDERS)
  -h, --help                      Show this help message
`;

const HAS_CTRL = /[\x00-\x1f\x7f]/;
const DRIVE_REL = /^[a-zA-Z]:(?![\\/])/;

function assertLexicallySafeHostPath(raw: string, code: 'INVALID_VAULT' | 'INVALID_UNDO_DIR', label: string): string {
  if (!raw || !raw.trim() || HAS_CTRL.test(raw)) {
    throw new TidelineMcpError(code, `${label} path is invalid.`);
  }
  const trimmed = raw.trim();
  const slashed = trimmed.replace(/\\/g, '/');
  if (slashed.startsWith('//')) {
    throw new TidelineMcpError(code, `${label} must not be a UNC network or device path.`);
  }
  if (DRIVE_REL.test(trimmed)) {
    throw new TidelineMcpError(code, `${label} must not be a drive-relative path.`);
  }
  // Reject Windows Alternate Data Stream (:) after stripping optional leading drive prefix (e.g. C:)
  const withoutDrive = slashed.replace(/^[a-zA-Z]:/, '');
  if (withoutDrive.includes(':')) {
    throw new TidelineMcpError(code, `${label} must not contain colon / Alternate Data Stream syntax.`);
  }
  return trimmed;
}

function normForCompare(p: string): string {
  const resolved = path.resolve(p).replace(/[\\/]+$/, '');
  return process.platform === 'win32' ? resolved.toLowerCase() : resolved;
}

export function isSameOrInside(candidate: string, baseDir: string): boolean {
  const a = normForCompare(candidate);
  const b = normForCompare(baseDir);
  if (a === b) return true;
  return a.startsWith(b + path.sep);
}

/**
 * Checks whether any existing path component from root to target is a symlink or NTFS junction.
 * On macOS, top-level OS symlinks (/var, /tmp, /etc) are skipped so os.tmpdir() remains usable.
 */
function hasSymlinkComponent(targetPath: string): string | null {
  const abs = path.resolve(targetPath);
  const parsed = path.parse(abs);
  const rel = abs.slice(parsed.root.length);
  const segments = rel.split(/[\\/]+/).filter(Boolean);
  let cur = parsed.root;
  for (let i = 0; i < segments.length; i++) {
    cur = path.join(cur, segments[i]);
    if (process.platform === 'darwin' && i === 0 && (cur === '/var' || cur === '/tmp' || cur === '/etc')) {
      continue;
    }
    let st: fs.Stats;
    try {
      st = fs.lstatSync(cur);
    } catch (e) {
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT' || code === 'ENOTDIR') break;
      throw e;
    }
    if (st.isSymbolicLink()) return cur;
  }
  return null;
}

export function assertValidConfigDir(raw: string): string {
  if (
    !raw ||
    raw !== raw.trim() ||
    raw === '.' ||
    raw === '..' ||
    raw.includes('/') ||
    raw.includes('\\') ||
    raw.includes(':') ||
    HAS_CTRL.test(raw) ||
    /[. ]$/.test(raw)
  ) {
    throw new TidelineMcpError(
      'INVALID_CONFIG_DIR',
      `Invalid --config-dir "${raw}": must be a single safe directory name.`,
      {configDir: raw},
    );
  }
  return raw;
}

export function assertSafeVaultDir(rawVault: string): {vaultPath: string; vaultRealpath: string} {
  if (!rawVault || !rawVault.trim()) {
    throw new TidelineMcpError('INVALID_VAULT', 'Vault path is required (--vault or TIDELINE_VAULT).');
  }
  const checked = assertLexicallySafeHostPath(rawVault, 'INVALID_VAULT', 'Vault');
  const resolved = path.resolve(checked);
  let lstat: fs.Stats;
  try {
    lstat = fs.lstatSync(resolved);
  } catch {
    throw new TidelineMcpError('INVALID_VAULT', `Vault path does not exist: ${rawVault}`);
  }
  if (lstat.isSymbolicLink()) {
    throw new TidelineMcpError('INVALID_VAULT', 'Vault path must not be a symbolic link or junction.');
  }
  if (!lstat.isDirectory()) {
    throw new TidelineMcpError('INVALID_VAULT', 'Vault path must be an existing directory.');
  }
  const sym = hasSymlinkComponent(resolved);
  if (sym) {
    throw new TidelineMcpError('INVALID_VAULT', `Vault path traverses a symbolic link or junction: ${sym}`);
  }
  const vaultRealpath = fs.realpathSync(resolved);
  return {vaultPath: resolved, vaultRealpath};
}

export function assertSafeUndoDir(rawUndo: string, vaultRealpath: string): string {
  const checked = assertLexicallySafeHostPath(rawUndo, 'INVALID_UNDO_DIR', 'Undo directory');
  const resolved = path.resolve(checked);

  // Reject any symlink / NTFS junction along existing components
  const sym = hasSymlinkComponent(resolved);
  if (sym) {
    throw new TidelineMcpError(
      'INVALID_UNDO_DIR',
      'Undo directory must not be or traverse a symbolic link or junction.',
      {undoDir: resolved, symlink: sym},
    );
  }

  // If it already exists, ensure it is a real directory (not a file or symlink)
  let deepestExisting = resolved;
  const missingTail: string[] = [];
  while (true) {
    try {
      const st = fs.lstatSync(deepestExisting);
      if (st.isSymbolicLink()) {
        throw new TidelineMcpError('INVALID_UNDO_DIR', 'Undo directory must not be a symbolic link or junction.');
      }
      if (!st.isDirectory()) {
        throw new TidelineMcpError('INVALID_UNDO_DIR', 'Undo directory path points to a non-directory.');
      }
      break;
    } catch (e) {
      if (e instanceof TidelineMcpError) throw e;
      const code = (e as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        const parent = path.dirname(deepestExisting);
        if (parent === deepestExisting) {
          throw new TidelineMcpError('INVALID_UNDO_DIR', 'Undo directory parent does not exist.');
        }
        missingTail.unshift(path.basename(deepestExisting));
        deepestExisting = parent;
        continue;
      }
      throw new TidelineMcpError('INVALID_UNDO_DIR', `Unable to inspect undo directory: ${(e as Error).message}`);
    }
  }

  const baseReal = fs.realpathSync(deepestExisting);
  const undoRealpath = missingTail.length ? path.join(baseReal, ...missingTail) : baseReal;

  // Must be strictly outside vaultRealpath, NOT equal to vaultRealpath, and NOT an ancestor of vaultRealpath
  if (isSameOrInside(undoRealpath, vaultRealpath) || isSameOrInside(vaultRealpath, undoRealpath)) {
    throw new TidelineMcpError(
      'INVALID_UNDO_DIR',
      'Undo directory must be strictly outside the vault (cannot be inside, equal to, or an ancestor of the vault).',
      {undoDir: undoRealpath},
    );
  }

  return undoRealpath;
}

function normalizeRelList(raw: string | undefined, asDirPrefix: boolean): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const part of raw.split(',')) {
    const cleaned = part
      .trim()
      .replace(/\\/g, '/')
      .replace(/\/{2,}/g, '/')
      .replace(/^(?:\.\/|\/)+/, '')
      .replace(/\/+$/, '');
    if (!cleaned) continue;
    if (cleaned.split('/').includes('..') || cleaned.includes(':') || HAS_CTRL.test(cleaned)) continue;
    const entry = asDirPrefix ? `${cleaned}/` : cleaned;
    if (!out.includes(entry)) out.push(entry);
  }
  return out;
}

export function parseCliArgs(argv: string[], env: NodeJS.ProcessEnv = process.env): CliParseResult {
  let vault = env.TIDELINE_VAULT || '';
  let readOnly = env.TIDELINE_READ_ONLY === '1' || env.TIDELINE_READ_ONLY === 'true';
  let configDir = env.TIDELINE_CONFIG_DIR || '.obsidian';
  let allowAskReadRaw = env.TIDELINE_ALLOW_ASK_READ_PATHS || '';
  let undoDirRaw = env.TIDELINE_UNDO_DIR || '';
  let zoteroRaw = env.TIDELINE_ZOTERO_FOLDERS || '';

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '-h' || arg === '--help') {
      return {help: true, usage: CLI_USAGE};
    }
    if (arg === '--read-only') {
      readOnly = true;
      continue;
    }
    const takeValue = (flag: string): string => {
      const next = argv[++i];
      if (next === undefined) {
        throw new TidelineMcpError('INVALID_ARGUMENTS', `Missing value for ${flag}`);
      }
      return next;
    };
    if (arg === '--vault') {
      vault = takeValue('--vault');
    } else if (arg.startsWith('--vault=')) {
      vault = arg.slice('--vault='.length);
    } else if (arg === '--config-dir') {
      configDir = takeValue('--config-dir');
    } else if (arg.startsWith('--config-dir=')) {
      configDir = arg.slice('--config-dir='.length);
    } else if (arg === '--allow-ask-read-paths') {
      allowAskReadRaw = takeValue('--allow-ask-read-paths');
    } else if (arg.startsWith('--allow-ask-read-paths=')) {
      allowAskReadRaw = arg.slice('--allow-ask-read-paths='.length);
    } else if (arg === '--undo-dir') {
      undoDirRaw = takeValue('--undo-dir');
    } else if (arg.startsWith('--undo-dir=')) {
      undoDirRaw = arg.slice('--undo-dir='.length);
    } else if (arg === '--zotero-folders') {
      zoteroRaw = takeValue('--zotero-folders');
    } else if (arg.startsWith('--zotero-folders=')) {
      zoteroRaw = arg.slice('--zotero-folders='.length);
    } else {
      throw new TidelineMcpError('INVALID_ARGUMENTS', `Unknown option: ${arg}`);
    }
  }

  const validConfigDir = assertValidConfigDir(configDir);
  const {vaultPath, vaultRealpath} = assertSafeVaultDir(vault);
  const undoDir = undoDirRaw.trim() ? assertSafeUndoDir(undoDirRaw, vaultRealpath) : null;

  // Keep raw allowAskReadPaths normalized; system dirs remain permanently blocked at policy evaluation
  const allowAskReadPaths = normalizeRelList(allowAskReadRaw, false).map(entry =>
    entry.endsWith('.md') ? entry : `${entry.replace(/\/+$/, '')}/`,
  );
  const zoteroFolders = normalizeRelList(zoteroRaw, false).filter(folder => {
    const first = folder.split('/')[0].toLowerCase();
    return first !== validConfigDir.toLowerCase() && first !== '.obsidian' && first !== '.git' && first !== '.trash';
  });

  return {
    help: false,
    options: {
      vaultPath,
      vaultRealpath,
      readOnly,
      configDir: validConfigDir,
      allowAskReadPaths,
      undoDir,
      zoteroFolders,
    },
  };
}
