// AI 供应商：ACP（Agent Client Protocol）客户端。0.3 起替代直接打包的 Claude Agent SDK（使用者 2026-11-08 决定）。
// 插件只做 ACP 的“客户端”：在本机启动一个 ACP 代理程序（stdin / stdout 上逐行 JSON-RPC），工作目录是仓库。
//   Claude Code → claude-agent-acp；Codex → codex-acp；Antigravity → agy acp；CodeBuddy → codebuddy --acp；
//   DeepSeek Harness → dsh --profile acp；也可以填任意 ACP 代理的命令。
// askMode：代理自己的“权限模式”里会把每次改动交给客户端问的那一档。有的代理默认自己放行（CodeBuddy 的 auto、Codex 的 agent），
//   那样 session/request_permission 不会发过来、潮线的保护名单就管不到，所以开会话后先切到这一档。
//   Claude Code 切不成、确认不了就不发提示；每次发话前再切一次，对话中途变了就切回，切不回就停下。
//   其他几家切不成、确认不了，对话照常开始，发 mode 事件，由界面在这段对话里一直提醒。
// 代理程序和它的登录都由使用者自己安装、自己保存，插件不打包任何一家的开发包，也不经手订阅凭据。
// 权限：代理要用工具时发 session/request_permission，这里先过 policy.ts（三张保护名单 + 三档权限），需要时交给界面出卡片；
//   代理若请插件读写文件（fs/read_text_file、fs/write_text_file），同样先过 policy.ts，写入经 Obsidian 的接口。
//   Claude Code 自己读写文件：给它传 Claude Code 的权限规则，每一种工具都先来问插件（ask），不能改的位置直接拒绝（deny）；
//   读取和搜索由插件按当时的名单判断，不碰“读取前先问”的位置就直接放行，不出卡片；不读写文件也不运行命令的工具按名字决定（policy.ts 的 decideClaude）。
// 只在电脑上用（插件本身 isDesktopOnly）。测试工具里换成 harness/fake-claude.js。
import {decide, decideClaude, folder, locate, ownHelper, readSpots, targets} from './policy.ts';
import {claimOf, commandsOf, editorClaim, given, merge, toolOf} from './tool-files.ts';
import {FOLDERS} from '../data/index.ts';
import type {OwnHelper} from './policy.ts';
import type {PolicyLists} from '../data/types.ts';
import type {
  AcpConfigOption, AcpContentItem, AcpInitResult, AcpLegacyModels, AcpPermissionOption, AcpSession, AcpSessionOptions, AcpSessionResult, AcpSessionUpdate,
  AcpToolCall, AskFile, ModelOption, NormalizedTool, PolicyResult, ProbeResult, ProviderConf, ProviderPreset, ResolvedProvider, RpcMessage, SearchClaim, ToolInput, ToolClaim, ToolRecord,
} from './types.ts';
import type {AISettings} from '../plugin-types.ts';

// Node 的类型：只写这里用到的几样，不引 @types/node。tsconfig.json 的 "types": [] 与官方预检用的 TypeScript 6 一样不自动带 Node 类型，
// 引了会在预检里成为 any（报一串 no-unsafe-*）。运行时照旧：Node 模块在用到时才 require，process 是 Electron 渲染进程的全局
type NodeEnv = Record<string, string | undefined>;
interface NodeReadable { setEncoding(encoding: 'utf8'): unknown; on(event: 'data', listener: (chunk: string) => void): unknown }
interface NodeWritable { write(chunk: string): unknown; end(): unknown }
interface NodeChildProcess {
  pid?: number;
  stdin: NodeWritable; stdout: NodeReadable; stderr: NodeReadable; kill(): unknown;
  on(event: 'error', listener: (error: Error & {code?: string}) => void): unknown;
  on(event: 'exit', listener: (code: number | null) => void): unknown;
}
interface ChildProcessModule {
  spawn(command: string, args: string[], options: {cwd?: string; env?: NodeEnv; shell?: boolean; windowsHide: boolean; stdio: ['pipe', 'pipe', 'pipe'] | 'ignore'}): NodeChildProcess;
  execFileSync(file: string, args: string[], options: {encoding: 'utf8'; timeout: number; windowsHide: boolean}): string;
}
interface FsModule { existsSync(path: string): boolean; readFileSync(path: string, encoding: 'utf8'): string; openSync(path: string, flags: 'r'): number; readSync(fd: number, into: Uint8Array, offset: number, length: number, position: null): number; closeSync(fd: number): void; statSync(path: string): {isDirectory(): boolean}; readdirSync(path: string, options: {withFileTypes: true}): {name: string; isDirectory(): boolean; isSymbolicLink(): boolean}[]; lstatSync: (path: string) => unknown; realpathSync: {(path: string): string; native(path: string): string} }
interface PathModule { join(...parts: string[]): string }
interface OsModule { homedir(): string }
declare const process: {platform: string; env: NodeEnv};
// Node 模块在用到时才取（Obsidian 桌面版的渲染进程有 require；测试工具是纯浏览器，不会走到这里）
const nodeRequire = (name: string): unknown => window.require(name);
const cp = () => nodeRequire('child_process') as ChildProcessModule, fs = () => nodeRequire('fs') as FsModule, pathm = () => nodeRequire('path') as PathModule, os = () => nodeRequire('os') as OsModule;
const win = () => typeof process !== 'undefined' && process.platform === 'win32';

// 用 npm 装的：安装命令写明实际测过的最后一个版本，不装最新版。发新版前重新测过，再往后面加
const npm = (pkg: string, ...tested: string[]) => ({install: `npm install -g ${pkg}@${tested.at(-1)}`, tested});
// 各家的预设：启动命令、安装与登录办法、测过的版本、API 密钥用的环境变量
export const PRESETS: Record<string, ProviderPreset> = {
  claude: {name: 'Claude Agent', vendor: 'Anthropic', command: 'claude-agent-acp', args: [], ...npm('@agentclientprotocol/claude-agent-acp', '0.94.0', '0.119.2'), login: 'claude auth login', keyEnv: 'ANTHROPIC_API_KEY', claudeRules: true, askMode: 'default'},
  codex: {name: 'Codex', vendor: 'OpenAI', command: 'codex-acp', args: [], ...npm('@agentclientprotocol/codex-acp', '2.2.2'), connectOnly: true, login: 'codex login', keyEnv: 'OPENAI_API_KEY', askMode: 'read-only'},
  antigravity: {name: 'Antigravity', vendor: 'Google', command: 'agy', args: ['acp'], install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', installWin: 'irm https://antigravity.google/cli/install.ps1 | iex', tested: ['1.6.1', '1.6.4'], connectOnly: true, latestOnly: true, login: 'agy acp --login', keyEnv: 'GEMINI_API_KEY', keyAuthMethod: 'gemini-api-key', askMode: 'default'},
  codebuddy: {name: 'CodeBuddy', vendor: '腾讯云', command: 'codebuddy', args: ['--acp'], ...npm('@tencent-ai/codebuddy-code', '2.191.6'), connectOnly: true, login: 'codebuddy', keyEnv: 'CODEBUDDY_API_KEY', askMode: 'default'},
  // DeepSeek Harness：官方 README 没写安装命令、也没写 API 密钥的环境变量名。不给可复制的安装命令；
  // 密钥变量名按惯例填 DEEPSEEK_API_KEY，但标明未验证（unverified 里的话会显示在设置的供应商卡上）
  deepseek: {name: 'DeepSeek Harness', vendor: 'DeepSeek', command: 'dsh', args: ['--profile', 'acp'], install: '', login: '', keyEnv: 'DEEPSEEK_API_KEY',
    unverified: {install: '官方说明没有给出安装命令，请按 DeepSeek Harness 自己的说明安装（潮线没有验证过安装办法）', keyEnv: '这个变量名没有在官方文档里确认；不生效时改用它自己的凭据文件（$DSH_HOME/.credentials.yaml 或 .env）'}},
  custom: {name: '自定义', vendor: '', command: '', args: [], install: '', login: '', keyEnv: ''},
};
export const PROVIDERS = Object.keys(PRESETS);
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);
const PROTO_KEYS = new Set(['__proto__', 'constructor', 'prototype', ...Object.getOwnPropertyNames(Object.prototype)]);
export const isSafeKey = (k: string): boolean => !PROTO_KEYS.has(k);
/** 安全浅拷贝：仅复制自有可枚举且非原型链危险键的属性；若遇到危险键返回 true 以便调用方落盘净化 */
export function copySafe(target: Record<string, unknown>, src: unknown): boolean{
  if (!isRecord(src)) return false;
  let dropped = false;
  for (const k of Object.keys(src)) {
    if (!isSafeKey(k)) { dropped = true; continue; }
    target[k] = src[k];
  }
  return dropped;
}

export interface MigrateAIResult {
  ai: AISettings;
  changed: boolean;
  hadGemini: boolean;
  geminiOn: boolean;
  noticeSet: boolean;
}

const FALLBACK_AI_DEFAULTS: Omit<AISettings, 'providers'> & {providers: null} = {
  enabled: false, provider: 'claude', providers: null, model: 'sonnet', effort: 'high',
  permission: 'confirm', send: 'enter', notice: false, archiveDays: 30, saveFolder: '收件箱/',
};

// 存量本机 AI 设置迁移与容错：过滤原型链危险键、清理已移除的 gemini 孤儿键、默认供应商优先回退首个已开启预设（绝不偷开未启用预设），
// 仅原单开 gemini 且其余全关时置一次性温和提示标记，绝不触碰 Obsidian 密钥库。
export function migrateAISettings(rawAI: unknown, fallbackAI?: unknown, defaults = FALLBACK_AI_DEFAULTS): MigrateAIResult{
  const baseObj: Record<string, unknown> = {};
  copySafe(baseObj, defaults);
  let changed = false;
  if (copySafe(baseObj, fallbackAI)) changed = true;
  if (copySafe(baseObj, rawAI)) changed = true;
  const base = baseObj as unknown as AISettings;

  const rawProvidersField = isRecord(rawAI) && hasOwn(rawAI, 'providers') ? rawAI.providers : undefined;
  const rawProviders = isRecord(base.providers) ? base.providers as Record<string, unknown> : null;
  const hadGemini = !!rawProviders && hasOwn(rawProviders, 'gemini');
  const rawGemini = hadGemini ? rawProviders.gemini : undefined;
  const geminiOn = isRecord(rawGemini) && hasOwn(rawGemini, 'on') && rawGemini.on === true;

  const malformedProviders = rawProvidersField !== undefined && !isRecord(rawProvidersField);
  const freshInstall = !rawProviders && !malformedProviders;
  if (malformedProviders) changed = true;

  const providers: Record<string, ProviderConf> = {};
  if (rawProviders) {
    for (const k of Object.keys(rawProviders)) {
      if (k === 'gemini') { changed = true; continue; }
      if (!isSafeKey(k)) { changed = true; continue; }
      const v = rawProviders[k];
      if (isRecord(v)) {
        const safeV: Record<string, unknown> = {};
        if (copySafe(safeV, v)) changed = true;
        providers[k] = safeV as unknown as ProviderConf;
      }
    }
  }
  for (const id of PROVIDERS) {
    const raw = rawProviders && hasOwn(rawProviders, id) ? rawProviders[id] : undefined;
    const prev = isRecord(raw) ? raw : null;
    const defOn = freshInstall && id === 'claude';
    const curObj: Record<string, unknown> = {on: defOn, command: '', args: '', apiKeySecret: '', name: ''};
    if (prev && copySafe(curObj, prev)) changed = true;
    curObj.on = prev && hasOwn(prev, 'on') && typeof prev.on === 'boolean' ? prev.on : defOn;
    providers[id] = curObj as unknown as ProviderConf;
  }
  base.providers = providers;

  // 0.2 的 Claude Agent SDK 设置搬到 ACP：API 密钥归到 Claude Code 名下；旧的 claude 程序路径不再用
  if (hasOwn(base, 'apiKeySecret') && typeof base.apiKeySecret === 'string' && base.apiKeySecret && !base.providers.claude.apiKeySecret) {
    base.providers.claude.apiKeySecret = base.apiKeySecret;
  }
  delete base.apiKeySecret;
  delete base.exe;

  const firstOn = PROVIDERS.find(id => base.providers[id]?.on);
  if (!hasOwn(base, 'provider') || typeof base.provider !== 'string' || !hasOwn(PRESETS, base.provider)) {
    base.provider = firstOn || 'claude';
    changed = true;
  }

  if (hasOwn(base, 'geminiRemovedNotice') && base.geminiRemovedNotice !== true) {
    delete base.geminiRemovedNotice;
    changed = true;
  }

  let noticeSet = false;
  if (geminiOn && !firstOn) {
    if (!hasOwn(base, 'geminiRemovedNotice') || !base.geminiRemovedNotice) { base.geminiRemovedNotice = true; changed = true; }
    noticeSet = true;
  } else if (hasOwn(base, 'geminiRemovedNotice') && base.geminiRemovedNotice && firstOn) {
    delete base.geminiRemovedNotice;
    changed = true;
  }

  return {ai: base, changed, hadGemini, geminiOn, noticeSet};
}

export function dismissGeminiRemovedNotice(ai: AISettings | null | undefined): boolean{
  if (!isRecord(ai) || !hasOwn(ai, 'geminiRemovedNotice') || !ai.geminiRemovedNotice) return false;
  delete ai.geminiRemovedNotice;
  return true;
}
// 设置里每家一份：{command, args}（留空用预设），API 密钥只存密钥库里的名字
export function resolveProvider(id: string, conf: Record<string, Partial<ProviderConf> | undefined> = {}): ResolvedProvider{
  const p = hasOwn(PRESETS, id) ? PRESETS[id] : PRESETS.custom;
  const rawC = isRecord(conf) && hasOwn(conf, id) ? conf[id] : undefined;
  const c: Partial<ProviderConf> = isRecord(rawC) ? rawC : {};
  const args = typeof c.args === 'string' ? splitArgs(c.args) : Array.isArray(c.args) ? c.args : p.args;
  const install = win() && p.installWin ? p.installWin : p.install;
  return {...p, id, install, command: (typeof c.command === 'string' ? c.command : '').trim() || p.command, args: c.args === undefined || c.args === '' ? p.args : args};
}
function splitArgs(s: string | null | undefined): string[]{ const out: string[] = []; for (const m of String(s || '').matchAll(/"([^"]*)"|'([^']*)'|(\S+)/g)) out.push(m[1] ?? m[2] ?? m[3]); return out; }

// 找命令：写了路径就用它；否则 PATH（where / which），再看常见安装目录（Obsidian 拿到的 PATH 常常不含它们）
export function findCommand(command: string): {path: string | null; error?: string}{
  if (!command) return {path: null, error: '还没有填启动命令'};
  const looksPath = /[\\/]/.test(command);
  if (looksPath) return fs().existsSync(command) ? {path: command} : {path: null, error: `找不到“${command}”`};
  const cands: string[] = [];
  try { const out = cp().execFileSync(win() ? 'where.exe' : 'which', [command], {encoding: 'utf8', timeout: 5000, windowsHide: true}); cands.push(...out.split(/\r?\n/).map(s => s.trim()).filter(Boolean)); } catch { /* where / which 找不到会报错：接着看常见安装目录 */ }
  if (win()) {
    const dirs = [
      process.env.APPDATA ? pathm().join(process.env.APPDATA, 'npm') : '',
      process.env.LOCALAPPDATA ? pathm().join(process.env.LOCALAPPDATA, 'agy', 'bin') : '',
      process.env.LOCALAPPDATA ? pathm().join(process.env.LOCALAPPDATA, 'Programs', 'Antigravity') : '',
      process.env.USERPROFILE ? pathm().join(process.env.USERPROFILE, '.local', 'bin') : '',
    ].filter(Boolean);
    for (const d of dirs) cands.push(...['.exe', '.cmd', '.bat', ''].map(x => pathm().join(d, command + x)));
  }
  else cands.push(...['/opt/homebrew/bin', '/usr/local/bin', pathm().join(os().homedir(), '.local/bin'), pathm().join(os().homedir(), '.npm-global/bin')].map(d => pathm().join(d, command)));
  // Windows：去重（不分大小写），过滤掉不能直接运行的无扩展名脚本；保持目录先后顺序，仅在同一目录内让 .exe 优先于 .cmd / .bat
  const seen = new Set<string>(), uniq = cands.filter(c => { const k = win() ? c.toLowerCase() : c; if (seen.has(k)) return false; seen.add(k); return true; });
  const ok = uniq.filter(c => fs().existsSync(c) && (!win() || /\.(exe|cmd|bat)$/i.test(c)));
  if (win()) {
    const dirOf = (p: string) => p.replace(/[\\/][^\\/]+$/, '').toLowerCase();
    const rank = new Map<string, number>();
    for (const c of ok) { const d = dirOf(c); if (!rank.has(d)) rank.set(d, rank.size); }
    ok.sort((a, b) => (rank.get(dirOf(a))! - rank.get(dirOf(b))!) || (Number(/\.exe$/i.test(b)) - Number(/\.exe$/i.test(a))));
  }
  return ok.length ? {path: ok[0]} : {path: null, error: `没有找到 ${command}`};
}

/** 连接出错或代理退出时的错误（code：'EXIT'，或 Node 的错误码） */
type ConnError = Error & {code?: string};
/** 一条连接的回调。method 按协议总是有；万一代理发来没有 method 的通知，就原样是 undefined */
interface ConnectOptions {
  path: string; args: string[]; cwd: string; env: NodeEnv;
  onNotify?: (method: string | undefined, params: Record<string, unknown>) => void;
  onRequest: (method: string | undefined, params: Record<string, unknown>) => Promise<unknown>;
  onExit?: (error: ConnError) => void;
  onStderr?: (s: string) => void;
}
/** connect() 的结果 */
interface Connection {
  /** 发请求，等回应（timeout 毫秒，0 = 一直等）。T 是这个方法回应的样子（代理发来的，未校验） */
  call<T = unknown>(method: string, params: unknown, timeout?: number): Promise<T>;
  notify(method: string, params: unknown): void;
  close(): void;
  readonly alive: boolean;
}

// —— 一条 ACP 连接：逐行 JSON-RPC ——
function connect({path, args, cwd, env, onNotify, onRequest, onExit, onStderr}: ConnectOptions): Connection{
  const shell = win() && /\.(cmd|bat)$/i.test(path);
  const quote = (s: string) => /[\s"&|<>^]/.test(s) ? `"${String(s).replace(/"/g, '""')}"` : s;
  const child = shell ? cp().spawn(quote(path), args.map(quote), {cwd, env, shell: true, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']})
    : cp().spawn(path, args, {cwd, env, windowsHide: true, stdio: ['pipe', 'pipe', 'pipe']});
  let buf = '', seq = 0, dead: ConnError | null = null, exited = false; const waiting = new Map<number | string, {resolve(v: unknown): void; reject(e: unknown): void}>();
  const write = (m: RpcMessage) => { if (!dead) try { child.stdin.write(JSON.stringify(m) + '\n'); } catch { /* 管道已经关了：这条消息不发 */ } };
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (chunk: string) => { buf += chunk; let i; while ((i = buf.indexOf('\n')) >= 0) { const line = buf.slice(0, i).trim(); buf = buf.slice(i + 1); if (!line) continue; let m: RpcMessage; try { m = JSON.parse(line) as RpcMessage; } catch { continue; } void handle(m); } });
  child.stderr.setEncoding('utf8'); child.stderr.on('data', (s: string) => onStderr?.(s));
  const fail = (error: ConnError) => { if (dead) return; dead = error; for (const w of waiting.values()) w.reject(error); waiting.clear(); onExit?.(error); };
  child.on('error', e => fail(e));
  child.on('exit', code => { exited = true; fail(Object.assign(new Error(`代理程序已退出（${code}）`), {code: 'EXIT'})); });
  async function handle(m: RpcMessage){
    if (m.method === undefined && m.id !== undefined) { const w = waiting.get(m.id); waiting.delete(m.id); if (!w) return; if (m.error) w.reject(Object.assign(new Error(m.error.message || '代理程序出错'), {rpc: m.error})); else w.resolve(m.result); return; }
    if (m.id === undefined) { onNotify?.(m.method, m.params || {}); return; }
    try { write({jsonrpc: '2.0', id: m.id, result: await onRequest(m.method, m.params || {}) ?? null}); }
    catch (e) { write({jsonrpc: '2.0', id: m.id, error: {code: (e as ConnError).code === 'NOT_FOUND' ? -32601 : -32603, message: String((e as Error).message || e)}}); }
  }
  return {
    call<T = unknown>(method: string, params: unknown, timeout = 0): Promise<T>{ if (dead) return Promise.reject(dead); const id = ++seq; write({jsonrpc: '2.0', id, method, params: params as Record<string, unknown>});
      return new Promise<T>((resolve, reject) => { waiting.set(id, {resolve, reject}); if (timeout) window.setTimeout(() => { if (waiting.delete(id)) reject(new Error('代理程序没有回应')); }, timeout); }); },
    notify(method: string, params: unknown){ write({jsonrpc: '2.0', method, params: params as Record<string, unknown>}); },
    close(){
      dead ??= new Error('closed');
      try { child.stdin.end(); } catch { /* 已经关了 */ }
      const fallback = () => { if (!exited) try { child.kill(); } catch { /* 已经退出了 */ } };
      const pid = child.pid;
      if (!exited && win() && typeof pid === 'number' && Number.isInteger(pid) && pid > 0) {
        const root = process.env.SystemRoot || process.env.SYSTEMROOT || '';
        const sys = root ? pathm().join(root, 'System32', 'taskkill.exe') : '';
        const cmd = sys && fs().existsSync(sys) ? sys : 'taskkill';
        let spawned = false;
        try {
          const tk: Partial<Pick<NodeChildProcess, 'on'>> | undefined = cp().spawn(cmd, ['/PID', String(pid), '/T', '/F'], {windowsHide: true, stdio: 'ignore'});
          spawned = true;
          tk?.on?.('error', fallback);
          tk?.on?.('exit', code => { if (code) fallback(); });
        } catch { /* taskkill 不可用时退回直接结束 */ }
        if (spawned) return;
      }
      fallback();
    },
    get alive(){ return !dead; },
  };
}
// 代理报的模型清单：新协议在 configOptions 里（category 'model'），旧的不稳定接口在 session/new 结果的 models.availableModels 里。
// 同名的（如同一模型的两个区域）在名字后面补上 id，模型菜单靠名字区分。
const flat = (o: AcpConfigOption | undefined) => (o?.options || []).flatMap(x => x.options ? x.options : [x]);
export function modelList(configs: AcpConfigOption[] | null | undefined, legacy: AcpLegacyModels | null | undefined): ModelOption[]{
  const o = (configs || []).find(o => o.category === 'model' || o.id === 'model');
  const raw = o ? flat(o).map(x => ({value: x.value ?? x.id, name: x.name || String(x.value ?? x.id)})) : (legacy?.availableModels || []).map(m => ({value: m.modelId, name: m.name || m.modelId}));
  const seen = new Map<string, number>(); for (const m of raw) seen.set(m.name, (seen.get(m.name) || 0) + 1);
  return raw.filter((m): m is ModelOption => m.value != null && m.value !== '').map(m => seen.get(m.name)! > 1 ? {...m, name: `${m.name} (${m.value})`} : m);
}
const CLIENT = {protocolVersion: 1, clientCapabilities: {fs: {readTextFile: true, writeTextFile: true}, terminal: false}, clientInfo: {name: 'tideline', title: '潮线', version: '0.3'}};
const isAuthError = (e: {message?: string; rpc?: {code?: number}} | null | undefined) =>
  e?.rpc?.code === -32000 || /auth|log ?in|credential|api[_ ]?key|401/i.test(String(e?.message || ''));

// 检查：只做握手（initialize），不开会话、不花用量
// models: true 时再开一个空会话读模型清单（使用者在设置里点“检查”或打开这一家时；不发提示，不花用量）。也可以给一个函数，按它报的版本决定读不读
export async function probe(provider: ResolvedProvider, {cwd, apiKey, models = false}: {cwd?: string; apiKey?: string; models?: boolean | ((version: string) => boolean)} = {}): Promise<ProbeResult>{
  const f = findCommand(provider.command); if (!f.path) return {ok: false, error: f.error, path: null};
  const env = {...process.env}; if (apiKey && provider.keyEnv) env[provider.keyEnv] = apiKey;
  let stderr = '';
  const c = connect({path: f.path, args: provider.args, cwd: cwd || os().homedir(), env, onRequest: async () => { throw Object.assign(new Error('not supported'), {code: 'NOT_FOUND'}); }, onStderr: s => { stderr += s; }});
  try { const r = await c.call<AcpInitResult>('initialize', CLIENT, 20000);
    let list: ModelOption[] | null = null, authRequired = false;
    if (typeof models === 'function' ? models(r.agentInfo?.version || '') : models) {
      if (apiKey && provider.keyAuthMethod && (r.authMethods || []).some(a => a.id === provider.keyAuthMethod)) {
        try { await c.call('authenticate', {methodId: provider.keyAuthMethod}, 20000); }
        catch (e) { if (isAuthError(e as {message?: string; rpc?: {code?: number}})) authRequired = true; }
      }
      if (!authRequired) {
        try { const s = await c.call<AcpSessionResult | null>('session/new', {cwd: cwd || os().homedir(), mcpServers: []}, 30000); list = modelList(s?.configOptions, s?.models); }
        catch (e) { if (isAuthError(e as {message?: string; rpc?: {code?: number}})) authRequired = true; }
      }
    }
    return {ok: true, ...(authRequired ? {authRequired: true} : {}), models: list, path: f.path, name: r.agentInfo?.title || r.agentInfo?.name || provider.name, version: r.agentInfo?.version || '', protocol: r.protocolVersion, auth: (r.authMethods || []).map(a => a.name || a.id), loadSession: !!r.agentCapabilities?.loadSession}; }
  catch (e) { return {ok: false, path: f.path, error: String((e as Error).message || e).slice(0, 200) + (stderr ? '：' + stderr.trim().split('\n').pop()!.slice(0, 160) : '')}; }
  finally { c.close(); }
}

// Claude Code 的权限规则（它自己读写文件，不经插件）。ask：不管名单是什么、它在哪种权限模式，每一种工具都先来问插件，由 permission 按当时的名单判断。
// '*' 管到没有列到的和它以后新加的工具；读取、搜索、命令和改文件的几种另外写明，不认 '*' 的旧版也照问。
// Grep、Glob、命令的规则不带路径（带路径的不起作用，见 https://code.claude.com/docs/en/permissions ）。
// deny：不能改的位置，以及潮线内不启用的计划模式工具
const CLAUDE_ASK = ['*', 'Read(./**)', 'Grep', 'Glob', 'Bash', 'PowerShell', 'Monitor', 'Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const ruleGlob = (item: string) => { const x = String(item).replace(/\\/g, '/').replace(/^\.?\//, ''); return './' + (x.endsWith('/') ? x + '**' : x); };
function claudeRules(lists: Partial<PolicyLists>){
  const deny = (lists.noWrite || []).flatMap(f => ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].map(t => `${t}(${ruleGlob(f)})`));
  return {permissions: {ask: CLAUDE_ASK, deny: [...deny, 'EnterPlanMode', 'ExitPlanMode']}};
}
// 给 Claude 的会话说明（接在它自带的说明后面）：列、搜、读笔记用能写明文件夹的工具，少弹窗。只是告诉它怎么做，放不放行仍由上面的规则和 policy.ts 决定
function claudeNote(cwd: string): string{
  const have = Object.values(FOLDERS).filter(f => !f.endsWith('.md') && fs().existsSync(pathm().join(cwd, f)));
  return ['你在 Obsidian 插件“潮线”里，当前目录是使用者的笔记仓库。运行命令，或者查找、搜索时没有写明文件夹，每一次都会弹窗打断使用者。所以：',
    '- 看文件夹里有什么：用 Glob，把文件夹写在 pattern 最前面，如 pattern 填“想法/**/*.md”；不要以 ** 开头。',
    '- 搜索内容：用 Grep，一定写明文件夹，如 path 填“想法”。',
    '- 读笔记：用 Read。',
    '- 列文件夹、查找、搜索、读笔记，都不要用 Bash、PowerShell 一类的命令。',
    '- 使用者说的“想法”“任务”等，一般就是同名的文件夹：先看那个文件夹，不要先在整个仓库里找它。' + (have.length ? `这个仓库里有：${have.join('、')}。` : ''),
    '- 交给子代理做这些事时，把上面几条写进给它的说明里。',
    '有的位置读之前会先问使用者；没有同意的，不要换别的办法去读。'].join('\n');
}
// 使用者自己写的子代理：仓库和它上面各级文件夹的 .claude/agents，以及 Claude 配置文件夹的 agents，连子文件夹。读不出来时为 null。
// 这里是同步读，不能卡住界面：每份只读开头 HELPER_BYTES 字节，一共只看 HELPER_ITEMS 项（文件、文件夹都算）。到了上限还没看完，也是读不出来
const HELPER_BYTES = 16384, HELPER_ITEMS = 1000;
function ownHelpers(cwd: string): OwnHelper[] | null{
  const io = fs(), join = (...parts: string[]) => pathm().join(...parts), out: OwnHelper[] = [], seen = new Set<string>(), dirs = new Set([join(process.env.CLAUDE_CONFIG_DIR || join(os().homedir(), '.claude'), 'agents')]);
  let items = 0;
  // 没有这个文件夹，或链接指着的东西已经没有了：当作没有。其余的错误都算读不出来
  const unlessGone = <T>(f: () => T): T | null => { try { return f(); } catch (e) { if (['ENOENT', 'ENOTDIR'].includes((e as ConnError).code || '')) return null; throw e; } };
  const read = (at: string): OwnHelper | null => { const fd = io.openSync(at, 'r'), bytes = new Uint8Array(HELPER_BYTES); let n = 0;
    try { for (let got = 1; got && n < bytes.length; n += got) got = io.readSync(fd, bytes, n, bytes.length - n, null); } finally { io.closeSync(fd); }
    return ownHelper(new TextDecoder().decode(bytes.subarray(0, n)), n === bytes.length); };
  const walk = (dir: string, deeper: number): void => {
    // 按实际位置记下看过的文件夹：链接绕回来的、几个链接指着同一处的，只看一次
    const real = unlessGone(() => io.realpathSync(dir)); if (real === null || seen.has(real)) return; seen.add(real);
    for (const x of unlessGone(() => io.readdirSync(dir, {withFileTypes: true})) || []) { if (++items > HELPER_ITEMS) throw new Error('要看的太多：' + dir);
      const at = join(dir, x.name), folder = x.isSymbolicLink() ? unlessGone(() => io.statSync(at).isDirectory()) : x.isDirectory();
      if (folder) { if (!deeper) throw new Error('文件夹套得太深：' + at); walk(at, deeper - 1); } else if (folder === false && /\.md$/i.test(x.name)) { const one = unlessGone(() => read(at)); if (one) out.push(one); } }
  };
  try {
    for (const root of new Set([cwd, io.realpathSync(cwd)])) for (let at = root.replace(/\\/g, '/').replace(/\/+$/, ''), was = ''; at && at !== was && !/^\/\/[^/]*$/.test(at); was = at, at = at.replace(/\/[^/]*$/, '')) dirs.add(join(at + '/', '.claude', 'agents'));
    for (const dir of dirs) walk(dir, 8);
    return out;
  } catch { return null; }
}
// 统一部分工具的参数别名与类别，便于通知和权限请求按同一口径判断
const ALIASES: Record<string, Record<string, string>> = {Grep: {file_path: 'path'}, Write: {path: 'file_path', file_text: 'content', file_content: 'content'}, Edit: {path: 'file_path', old_str: 'old_string', old_text: 'old_string', new_str: 'new_string', new_text: 'new_string'}};
function canonical<T extends AcpToolCall | AcpSessionUpdate>(tc: T, name: string | undefined): T{
  const raw = tc.rawInput; if (!raw || !name) return tc;
  if (name === 'Monitor' || name === 'REPL') return {...tc, kind: 'execute', rawInput: {...raw, command: raw.command ?? (typeof raw.code === 'string' ? raw.code : raw.ws?.url ? '连接 ' + raw.ws.url : undefined)}};
  const names = hasOwn(ALIASES, name) ? ALIASES[name] : {};
  return {...tc, rawInput: Object.fromEntries(Object.entries(raw).map(([k, v]) => [hasOwn(names, k) && !hasOwn(raw, names[k]) ? names[k] : k, v]))};
}
// ACP 的工具调用 → policy.ts 认得的工具名与参数
// session/update 里的 tool_call、tool_call_update 也按工具调用读（它们的 content 是内容块数组）
export function asTool(tc: AcpToolCall | AcpSessionUpdate): NormalizedTool{
  const raw = tc.rawInput || {}, name = tc._meta?.claudeCode?.toolName || tc.name || '', loc = tc.locations?.[0]?.path, diff = ((tc.content || []) as AcpContentItem[]).find(c => c.type === 'diff');
  const file = [raw.file_path, raw.path, raw.notebook_path, diff?.path, loc, raw.Path, raw.filePath, raw.TargetFile, raw.target_file, raw.AbsolutePath].find(given);
  if (tc.kind === 'execute' || /^(Bash|PowerShell|shell|exec)/i.test(name) || /^(run_command|execute_command)$/i.test(name)) return {tool: 'Bash', input: {command: commandsOf(raw)[0] || tc.title || ''}};
  if (tc.kind === 'edit' || tc.kind === 'delete' || tc.kind === 'move' || /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name) || /^(write_file|write_to_file|edit_file|replace_file_content|multi_replace_file_content)$/i.test(name)) return {tool: /^(Write|Edit|MultiEdit|NotebookEdit)$/.test(name) ? name : 'Write', input: {...raw, file_path: file, ...(raw.content === undefined && raw.Content !== undefined ? {content: raw.Content} : {})}, diff};
  if (tc.kind === 'search' || /^(Grep|Glob|LS)$/.test(name) || /^(grep_search|find_by_name|list_dir|search_files)$/i.test(name)) return {tool: /^(Grep|Glob|LS)$/.test(name) ? name : 'Grep', input: {...raw, path: [raw.path, loc, raw.SearchPath, raw.DirectoryPath, raw.directory, raw.dir, raw.Path].find(given) ?? ''}};
  if (tc.kind === 'read' || name === 'Read' || /^(read_file|view_file)$/i.test(name)) return {tool: 'Read', input: {file_path: file}};
  if (/^mcp__/.test(name)) return {tool: name, input: raw};
  return {tool: name || tc.kind || 'other', input: raw, other: true};
}
// 请求自己看不出是读是写时，按同一个编号的通知与请求并起来的内容认：工具名或类别。认不出返回 null
function identify(r: ToolRecord): NormalizedTool | null{
  if (/^mcp__/.test(r.name || '')) return null;
  const name = toolOf(r.name) || (r.kind ? '' : toolOf(r.title)) || r.name;
  const call = {kind: r.kind, name, title: r.title, rawInput: r.raw, locations: r.paths.map(path => ({path})), content: r.diffs}, editor = editorClaim(r, r.raw)[0], tc = asTool(editor ? {...call, kind: editor, name: ''} : call);
  if (!tc.other) return tc;
  return !r.name && !r.kind && r.raw?.command !== undefined ? asTool({...call, kind: 'execute'}) : null;
}
// 说过要改文件的：按改文件来写
const asWrite = (r: ToolRecord): NormalizedTool => { const tool = toolOf(r.name); return asTool({kind: 'edit', name: claimOf(tool)[0] === 'write' ? tool : 'Write', title: r.title, rawInput: r.raw, locations: r.paths.map(path => ({path})), content: r.diffs}); };

const THOUGHT_ALIAS: Record<string, string[]> = {
  xhigh: ['xhigh', 'extra', 'extra_high', 'extra-high'],
  extra: ['extra', 'xhigh', 'extra_high', 'extra-high'],
};
export function pickOption(o: AcpConfigOption | undefined, cat: string, want: string | undefined): string | null{
  if (!o || !want) return null;
  const opts = flat(o).map(x => ({v: x.value ?? x.id, n: x.name || ''})).filter((x): x is {v: string; n: string} => x.v != null && x.v !== '');
  const w = String(want).toLowerCase();
  const hit = opts.find(x => x.v === want) || opts.find(x => x.v.toLowerCase() === w);
  if (hit) return hit.v;
  if (cat === 'thought_level') {
    const aliases = THOUGHT_ALIAS[w];
    if (aliases) {
      const byAlias = opts.find(x => aliases.includes(x.v.toLowerCase()) || aliases.includes(x.n.toLowerCase()));
      if (byAlias) return byAlias.v;
    }
  }
  return opts.find(x => x.v.toLowerCase().includes(w))?.v || null;
}

/** 一个确定的位置（policy.ts 的 locate）；missing 是磁盘上还没有它，unsure 是说不准它实际在哪里。id 相同的是磁盘上同一处；from 是代理写的那个位置，root 是判断时仓库根的实际位置 */
interface Spot { at: string; rel: string | null; missing?: boolean; unsure?: boolean; id?: string; from?: Spot; root?: string }
// 仓库里的路径在磁盘上的实际位置：符号链接、目录联接、短文件名都解开。仓库根本身可以是链接，两边都按实际位置比。仓库根解析不了时抛错
function places(cwd: string){
  const {realpathSync, lstatSync} = fs(), windows = /^([a-zA-Z]:|[\\/]{2})/.test(cwd), none = (e: unknown) => (e as ConnError).code === 'ENOENT';
  const same = (a: string, b: string) => a.normalize('NFC').toLowerCase() === b.normalize('NFC').toLowerCase(), under = (p: string, dir: string) => same(p.slice(0, dir.length), dir) && (p.length === dir.length || p[dir.length] === '/');
  let native = true;
  const real = (p: string) => { if (!native && /~\d/.test(p)) throw new Error('解不开短文件名：' + p); const x = native ? realpathSync.native(p) : realpathSync(p); if (!windows && x.includes('\\')) throw new Error('路径里有反斜杠：' + x); return x.replace(/\\/g, '/').replace(/\/+$/, ''); };
  let root: string; try { root = real(cwd); } catch { native = false; root = real(cwd); } // 有的虚拟盘不支持 native：改用逐段解析的，它解不开短文件名
  const base = cwd.replace(/\\/g, '/').replace(/\/+$/, '');
  return {root,
    // 代理按仓库的实际位置写的路径（仓库根是链接时），换成从仓库根写起的同一处
    own(p: string): string{ const x = p.replace(/\\/g, '/'); return !same(root, base) && under(x, root) ? base + x.slice(root.length) : p; },
    // 和写法是同一处（最多差大小写）时原样返回。还没有的，从最近的、存在的上级解析，再接上剩下的；链接指不到东西，或解析出错，抛错
    follow(loc: Spot): Spot{
      let head = loc.at, rest = '', at = '';
      for (;;) {
        try { at = real(head) + rest; break; } catch (e) { if (!none(e)) throw e; }
        let link = true; try { lstatSync(head); } catch (e) { if (!none(e)) throw e; link = false; }
        const i = head.lastIndexOf('/'), up = head.slice(0, i), top = up === '' || /^[a-zA-Z]:$/.test(up) ? up + '/' : up;
        if (link || i < 0 || top === head) throw new Error('说不准这个路径指向哪里：' + loc.at);
        rest = head.slice(i) + rest; head = top;
      }
      const rel = under(at, root) ? at.slice(root.length + 1) : null, missing = rest !== '', id = windows ? at.normalize('NFC').toLowerCase() : at;
      if (rel === null ? loc.rel === null && same(at, loc.at) : loc.rel !== null && same(rel, loc.rel)) return {at: loc.at, rel: loc.rel, id, ...(missing ? {missing} : {})};
      return {at: rel === null ? at : rel ? base + '/' + rel : base, rel, id, missing};
    }};
}
const SEARCH_TOOLS = new Set(['Glob', 'Grep', 'LS']), SEES = new Set([...SEARCH_TOOLS, 'Read']);
// 两次判断取更严的；同样严时用后一次的说法，要放行的文件夹合在一起
const RANK: Record<PolicyResult['decision'], number> = {default: 0, allow: 0, ask: 1, deny: 2};
function stricter(a: PolicyResult, b: PolicyResult): PolicyResult{
  const folders = [...new Set([...(a.folders || []), ...(b.folders || [])])];
  return {...(RANK[b.decision] >= RANK[a.decision] ? b : a), ...(folders.length ? {folders} : {})};
}

// 一段对话（接口和以前的 claude.js 一样，controller.js 不用知道底下是哪家）
// onEvent({type: 'init'|'delta'|'text'|'tool'|'tool-done'|'result'|'error', …})；ask({tool, input, policy, reason, diff}) → 'once'|'session'|'deny'
export function createAcpSession({provider, cwd, model, effort, mode, lists, currentLists, apiKey, resume, onEvent, ask, files}: AcpSessionOptions): AcpSession{
  const allowed = new Set<string>(), P = provider; let perm = mode, sessionId: string | null = null, closed = false, ready: Promise<void>, conn: Connection | null = null;
  let configs: AcpConfigOption[] = [], commands: {name: string; description: string; argumentHint: string}[] = [], msgId: string | null = null, msgText = '', pendingPerm = new Set<{cancelled?: boolean}>();
  // “这次对话都允许”放行的文件夹。移出名单就不再算数，之后加回来要重新问（看的是每次判断时的名单）
  const granted = new Set<string>(), grant = (p: PolicyResult) => { for (const f of p.folders || []) { allowed.add(f); granted.add(f); } };
  const listsNow = (): Partial<PolicyLists> => {
    const now = P.claudeRules && currentLists ? {...lists, askRead: currentLists().askRead} : lists, asked = new Set((now.askRead || []).map(folder));
    for (const f of granted) if (!asked.has(f)) { granted.delete(f); allowed.delete(f); }
    return now;
  };
  const policy = (tool: string, input: ToolInput) => decide({tool, input, root: cwd, lists: listsNow(), mode: perm, allowed});
  // 自己写的子代理：开对话时有的和现在有的都算，Claude 可能还记着刚删掉的
  let helpersFirst: OwnHelper[] | null = []; const helpersNow = () => { const now = ownHelpers(cwd); return now && helpersFirst && [...helpersFirst, ...now]; };
  const toolNames = new Map<string, string>(); // Claude 的工具名：旧版 claude-agent-acp 的权限请求里没有，从之前的 tool_call 记下来
  // 每次工具调用的通知（tool_call、tool_call_update）里说过的：有的代理在权限请求里只写编号，或只写一部分文件。做完了就只留文件名与类别
  const records = new Map<string, ToolRecord>();
  const remember = (u: AcpSessionUpdate) => { const id = u.toolCallId; if (!id) return; const x = merge(records.get(id), u as AcpToolCall); records.set(id, u.status === 'completed' || u.status === 'failed' ? {...x, raw: undefined, diffs: [], steady: false} : x); };
  // 读写文件的工具都在这里判断：代理写的位置、它在磁盘上的实际位置各判一次，取更严的——一处要问就问，一处不许改就拒绝，两处都允许直接改才直接写。
  // spots 是各个目标的实际位置（和写的是同一处时就是写的位置；写法定不下位置的为 null），input 是换成实际位置后的参数：读写和确认卡片都用它们。
  // 实际位置说不准的（unsure）：读取先问，写入拒绝
  function judge(tool: string, written: ToolInput): {p: PolicyResult; input: ToolInput; spots: (Spot | null)[]; moved: boolean}{
    let disk: ReturnType<typeof places> | null = null, input = written, moved = false; const spots: (Spot | null)[] = [];
    try { disk = places(cwd); } catch { /* 仓库根解析不了：下面按说不准处理 */ }
    for (const k of ['file_path', 'notebook_path', 'path', 'pattern'] as const) { const v = written[k], x = disk && typeof v === 'string' && (k !== 'pattern' || tool === 'Glob') ? disk.own(v) : v; if (x !== v) input = {...input, [k]: x}; }
    let p = policy(tool, input); const write = p.kind === 'write', refuse = (reason: string) => ({p: {...p, decision: 'deny' as const, reason}, input, spots, moved});
    if (p.decision === 'deny' || (p.kind !== 'read' && !write)) return {p, input, spots, moved};
    for (const t of targets(tool, input, cwd)) {
      const loc = locate(t.path, cwd); if (write && (!loc || /^~([\\/]|$)/.test(t.path))) return refuse('定不下这个路径指向哪里，不改');
      let spot: Spot | null = loc;
      if (loc) try { if (!disk) throw new Error('仓库根解析不了'); spot = disk.follow(loc); } catch { if (write) return refuse('说不准这个文件实际在哪里，不改'); spot = {...loc, unsure: true}; p = {...p, decision: 'ask', reason: p.reason || '说不准实际在哪里，先问', paths: p.paths ?? [t.path]}; }
      if (spot) spot = {...spot, from: loc ?? undefined, root: disk?.root}; spots.push(spot); if (!spot || !loc || spot.at === loc.at) continue;
      moved = true; const path = spot.rel ?? spot.at; p = stricter(p, policy(tool === 'Read' || write ? tool : t.scope ? 'LS' : 'Read', t.scope ? {path} : {file_path: path || spot.at}));
    }
    if (moved) { p = {...p, paths: spots.map((s, k) => s ? s.rel ?? s.at : p.paths?.[k] ?? '')}; let k = 0; for (const key of ['file_path', 'notebook_path'] as const) if (input[key]) { const s = spots[k++]; if (s) input = {...input, [key]: s.at}; } }
    return {p, input, spots, moved};
  }
  // 等回答的这段时间里没有变：代理写的那个位置和判断过的实际位置，现在都还在原处；当时说不准的，现在也还说不准
  const settled = (s: Spot): boolean => { try { const disk = places(cwd), same = [s.from ?? s, s].every(x => disk.follow(x).at === s.at); return same && !s.unsure && disk.root === s.root; } catch { return !!s.unsure; } };
  // Claude 的读取与搜索：位置写得明白、写的与实际的位置都在仓库里且不碰受保护的位置，才直接放行，其余照问
  function claudeRead({p, input, spots, moved}: ReturnType<typeof judge>, tool: string): PolicyResult{
    const unclear: PolicyResult = {...p, decision: 'ask', paths: [input.file_path || input.path || input.pattern || '']}, search = SEARCH_TOOLS.has(tool);
    // 要搜的文件夹不存在时，说不准会搜到哪里；Glob 的文件夹经过链接时，说不准会不会跟过去。读还没有的文件：没有内容可读
    if (!readSpots(tool, input, cwd) || (search && spots.some(s => s?.missing)) || (tool === 'Glob' && moved)) return unclear;
    return {...p, decision: 'allow'};
  }
  const flush = () => { if (msgText) onEvent({type: 'text', text: msgText}); msgText = ''; msgId = null; };
  const option = (cat: string) => configs.find(o => o.category === cat || o.id === cat);
  const choose = (cat: string, want: string | undefined) => pickOption(option(cat), cat, want);
  // 它报了现在的配置。以前有模式这一项、这次没有了，就是不知道它在什么模式，不沿用上一次的
  const adopt = (o: AcpConfigOption[] | undefined) => { if (!o) return; const had = !!option('mode'); configs = o; const now = option('mode')?.currentValue; if (now !== undefined) { modeNow = now; heard++; } else if (had) modeNow = undefined; };
  const setConfig = async (cat: string, want: string | undefined) => { const v = choose(cat, want); if (!v || !sessionId) return; try { const r = await conn!.call<{configOptions?: AcpConfigOption[]} | null>('session/set_config_option', {sessionId, configId: option(cat)!.id, value: v}); adopt(r?.configOptions); } catch { /* 代理不认这一项：保持原样 */ } };
  let legacy: AcpLegacyModels | null = null; // 旧接口的 models（没有 configOptions 里的模型项时用）
  const modelLabel = () => { const o = option('model'), cur = o ? o.currentValue : legacy?.currentModelId; return modelList(configs, legacy).find(m => m.value === cur)?.name || cur || ''; };
  const setModel = async (want: string | undefined) => { if (!want || !sessionId) return; if (option('model')) return setConfig('model', want);
    const all = modelList(null, legacy), hit = all.find(m => m.value === want) || all.find(m => String(m.value).toLowerCase().includes(String(want).toLowerCase()));
    if (hit) try { await conn!.call('session/set_model', {sessionId, modelId: hit.value}); legacy!.currentModelId = hit.value; } catch { /* 代理不认这个模型：保持原样 */ } };

  // Claude 的权限模式：保持在 askMode，由潮线统一确认。modeNow 是它最后报的模式，heard 是它报过几次；stray 是切换的同时它又报了别的模式。
  // live 是正在回答的各句（可能连发了两句），各记各的中途变过几次；idle 是没有在回答时变过几次
  const strict = P.claudeRules ? P.askMode : undefined, live: {changes: number}[] = []; let modeNow: string | undefined, heard = 0, holding: Promise<void> | null = null, stray = false, idle = 0, stops = 0, opened = false;
  const modeError = (why: string): ConnError => Object.assign(new Error(`${live.length ? `${P.name} 离开了“每次都先问你”的权限模式（${strict}），切不回来，已经停下` : `没能让 ${P.name} 用“每次都先问你”的权限模式（${strict}），这次没有把话交给它`}。原因：${why.slice(0, 120)}。再发一次会重新连接；还是不行，请更新 ${P.command || '代理程序'}`), {code: 'MODE'});
  // 切到 askMode，核对它报的真的是；切不成、确认不了就抛错。同时要切的合成一次
  const until = async (told: () => boolean): Promise<boolean> => { for (let t = 0; !told() && t < 20; t++) await new Promise<void>(done => { window.setTimeout(done, 100); }); return told(); };
  const hold = (): Promise<void> => holding ??= (async () => { let sure = false;
    for (let i = 0; i < 3; i++) {
      const o = option('mode'), before = heard; stray = false;
      if (o ? !flat(o).some(x => (x.value ?? x.id) === strict) : !modeNow) throw modeError(o ? '它没有这个模式' : '它没有说明自己在什么模式');
      const r = await conn!.call<{configOptions?: AcpConfigOption[]} | null>(o ? 'session/set_config_option' : 'session/set_mode', {sessionId, ...(o ? {configId: o.id, value: strict} : {modeId: strict})}, 20000).catch((e: ConnError) => { throw e.code ? e : modeError(e.message); });
      adopt(r?.configOptions);
      // 回应里没有写现在是什么模式：等它的通知。有模式这一项的，这次切换之后说过才算，之前说的不算
      const told = () => o ? heard > before : modeNow === strict; sure = await until(told) && modeNow === strict;
      if (sure && !stray) return;
    }
    throw modeError(sure ? '它一再换成别的模式' : modeNow && modeNow !== strict ? `它报的是“${modeNow}”` : '它没有说现在是什么模式');
  })().finally(() => { holding = null; });
  // 停下：不再同意任何请求，关掉代理程序；下次发话会重新连接
  function halt(e: ConnError){ if (closed || !conn?.alive) return; flush(); closed = true; for (const t of pendingPerm) t.cancelled = true; if (sessionId) conn.notify('session/cancel', {sessionId});
    onEvent({type: 'error', message: e.message, code: e.code, provider: P}); conn.close(); onEvent({type: 'closed'}); }
  // 正在把模式切回来的，等切好；切不回来（已经停下）返回 false
  const steady = async (): Promise<boolean> => { while (holding) try { await holding; } catch { return false; } return !closed; };
  // 它报的模式变了：切回。同一句里变了三次以上就不再切，停下
  function watch(){
    if (closed) return; if (!strict) { report(); return; }
    if (modeNow === strict) return;
    if (holding) stray = true; else if (!opened) return; else if (Math.max(...live.map(x => ++x.changes), live.length ? 0 : ++idle) > 3) halt(modeError('它一再换成别的模式')); else hold().catch(halt);
  }
  // 其他几家：开对话时切一次，之后不再切，只看它报的是不是 askMode。asks 是上次告诉界面的；switched 是切换之前它报过几次，之后没有再报就是确认不了
  let asks: boolean | null = null, switched = 0;
  function report(){ if (!P.askMode || strict || closed || !opened) return; const now = heard > switched && modeNow === P.askMode; if (now !== asks) { asks = now; onEvent({type: 'mode', asks: now}); } }

  // 一次请求里的每个文件都判断，取最严的一个：有一个不许改就拒绝，都允许直接改才直接写，有一个要问就问。
  // tc 是代理写明的那个（asTool），all 是通知与请求并起来的：各处说的类别不同时（一处说读、一处说改），每个文件按每一种类别各判断一次。
  // 只有写法逐字相同、已经按同一类判断过的才不再判断；同一处的几种写法都判断，只在卡片里合成一个。
  // spots 是这些文件的实际位置，等回答之后逐个再核对
  function judgeAll(tc: NormalizedTool, name: string | undefined, all: ToolRecord): {p: PolicyResult; input: ToolInput; spots: (Spot | null)[]; files: AskFile[]; moved: boolean}{
    const first = judge(tc.tool, tc.input), search = SEARCH_TOOLS.has(tc.tool), main: ToolClaim = first.p.kind === 'write' ? 'write' : search ? 'search' : 'read', {paths, diffs} = all;
    const ruled = (j: ReturnType<typeof judge>, tool: string) => name === tc.tool && j.p.decision === 'default' && j.p.kind === 'read' ? claudeRead(j, tool) : j.p;
    const own = targets(tc.tool, tc.input, cwd).map(t => t.path), kinds = [main, ...all.claims.filter(c => c !== main && (c === 'read' || c === 'search'))], ps = [ruled(first, tc.tool)], spots = [...first.spots], files: AskFile[] = [], at = new Map<string, AskFile>();
    // 列进卡片：磁盘上同一处只列一次，另一种写法的改动内容也归到它
    const list = (written: string, spot: Spot | null | undefined) => { const k = spot?.id ?? spot?.at ?? written; let f = at.get(k); if (!f) { f = {path: spot ? spot.rel ?? spot.at : written, changes: []}; files.push(f); at.set(k, f); } at.set(written, f); };
    const more = (tool: string, input: ToolInput, other = false) => { const j = judge(tool, input), p = ruled(j, tool); ps.push(other && p.decision === 'default' ? {...p, decision: 'ask'} : p); spots.push(...j.spots); targets(tool, input, cwd).forEach((t, i) => list(t.path, j.spots[i])); };
    own.forEach((p, i) => list(p, first.spots[i]));
    for (const kind of kinds) {
      // 搜索自己写的 path：范围已经由模式定了
      const done = new Set(kind === main ? [...own, ...(search && given(all.raw?.path) ? [all.raw.path] : [])] : []);
      if (kind === 'search') for (const s of all.searches) { const last = toolOf(all.name), tool = s.tool || (SEARCH_TOOLS.has(last) ? last : 'Grep'); if (s.path) done.add(s.path); if (tool !== tc.tool || s.pattern !== (tc.input.pattern ?? '') || s.path !== tc.input.path) more(tool, {pattern: s.pattern, path: s.path}, kind !== main); }
      for (const p of new Set([...(search ? [] : own), ...paths])) if (!done.has(p)) more(kind === 'write' ? 'Write' : kind === 'search' ? 'LS' : 'Read', kind === 'search' ? {path: p} : {file_path: p}, kind !== main);
    }
    for (const d of diffs) (given(d.path) ? at.get(d.path) : files[0])?.changes.push(d);
    if (all.claims.includes('shell')) ps.push(judge('Bash', {command: all.commands.join('\n')}).p);
    if (all.claims.includes('mcp')) ps.push({decision: 'ask', reason: '使用外部工具（MCP）', kind: first.p.kind}); else if (main === 'write' && !own.length && !paths.length) ps.push({decision: 'deny', reason: '没有写明要改哪个文件', kind: 'write'});
    if (all.gap || (all.loose && paths.length > 1)) ps.push({decision: main === 'write' ? 'deny' : 'ask', reason: '有一处没有写明是哪个文件', kind: first.p.kind});
    const top = Math.max(...ps.map(x => RANK[x.decision])), worst = ps.filter(x => RANK[x.decision] === top), folders = [...new Set(ps.flatMap(x => x.folders || []))];
    // 说法互相矛盾的，照改文件出卡片。矛盾的，还要运行命令或用外部工具的，都不给“这次对话都允许”
    const outside = all.claims.includes('mcp'), once = kinds.length > 1 || outside || all.claims.includes('shell');
    const p = {...worst[0], ...(kinds.length > 1 ? {kind: first.p.kind} : {}), ...(once ? {folders: undefined} : ps.length > 1 && folders.length ? {folders} : {})};
    return {p: files.length < 2 && !outside ? p : {...p, reason: [...new Set(worst.map(x => x.reason).filter(Boolean))].join('；'), ...(files.length < 2 ? {} : {paths: files.map(f => f.path)})}, input: first.input, spots, files, moved: first.moved};
  }

  const unsaid = (now: SearchClaim[], said: SearchClaim[]) => now.filter(s => !said.some(x => x.tool === s.tool && x.pattern === s.pattern && x.path === s.path));
  // 等回答的这段时间里，同一个编号又来了通知，说了新的类别、没写在卡片上的命令，或（按文件判断的）没判断过的文件。改了搜索条件的，按新条件再判断：范围不在判断过的位置里就算
  // before 是出卡片时并起来的，now 是现在的；later 是出卡片以后的通知里新说的搜索条件
  function grown(before: ToolRecord, now: ToolRecord, spots: (Spot | null)[], later: SearchClaim[]): boolean{
    if (now.claims.some(c => !before.claims.includes(c)) || now.commands.some(c => !before.commands.includes(c)) || (now.gap && !before.gap)) return true;
    const known = new Set(spots.map(s => s?.id)), searched = unsaid([...now.searches, ...later], before.searches);
    if (searched.length && before.claims.includes('shell')) return true;
    if (searched.some(({tool, pattern, path}) => { const as = SEARCH_TOOLS.has(tool) ? tool : 'Grep', input = {pattern, path}, j = judge(as, input); return !readSpots(as, input, cwd) || !j.spots.length || j.spots.some(s => !s?.id || !known.has(s.id)); })) return true;
    const fresh = spots.length ? now.paths.filter(p => !before.paths.includes(p)) : []; if (!fresh.length) return false;
    try { const disk = places(cwd); return fresh.some(p => { const loc = locate(disk.own(p), cwd); return !loc || !known.has(disk.follow(loc).id); }); } catch { return true; }
  }

  async function permission({toolCall: asked, options}: {toolCall: AcpToolCall; options: AcpPermissionOption[]}){
    // 正在把模式切回来：切好了才回答，切不回来就不同意
    if (!await steady()) return {outcome: {outcome: 'cancelled'}};
    const name = P.claudeRules ? asked._meta?.claudeCode?.toolName || asked.name || toolNames.get(asked.toolCallId || '') : undefined, toolCall = canonical(asked, name), before = records.get(toolCall.toolCallId || '');
    // 知道名字、又没有哪一处说它改文件、运行命令或是外部工具的：按名字决定
    const all = merge(before, toolCall), plainly = !!name && !toolOf(name) && all.claims.every(c => c === 'read' || c === 'search'), own: NormalizedTool = plainly ? {tool: name, input: toolCall.rawInput || {}, other: true} : asTool(name ? {...toolCall, name} : toolCall), title = toolCall.title || all.title, asks = own.tool === 'Bash' || /^mcp__/.test(own.tool);
    // 请求和同一个编号的通知里，有一处说要改文件就按改文件判断。只有参数像在改的：写明了文件，或说的是读、搜索，才算；命令和 MCP 工具每次都问，不看参数
    const edits = all.claims.includes('write') || (!asks && !all.claims.includes('mcp') && all.writes && (all.clear || SEES.has(own.tool) || all.claims.some(c => c === 'read' || c === 'search'))), found = own.other ? edits && !/^mcp__/.test(all.name || '') ? asWrite(all) : plainly ? null : identify(all) : null;
    const said = found ?? (edits && SEES.has(own.tool) ? asWrite(all) : own), tc = said.tool === 'Bash' && all.commands.length ? {...said, input: {command: all.commands.join('\n')}} : said, apart = asks || !!tc.other, j = apart ? null : judgeAll(tc, name, all), also = apart && edits ? judgeAll(asWrite(all), undefined, all) : null; let p = j ? j.p : plainly ? decideClaude(tc.tool, tc.input, perm, /^(Agent|Task)$/.test(tc.tool) ? helpersNow() : []) : judge(tc.tool, tc.input).p;
    if (also) p = also.p.decision === 'deny' ? also.p : {...p, ...(p.decision === 'deny' ? {} : {decision: 'ask' as const}), ...(also.files.length ? {reason: '还要改：' + also.files.map(f => f.path || '整个仓库').join('、')} : {})};
    // 请求自己没写明、靠通知补齐的：只能让决定更严。本来要出的卡片照出，也不给“这次对话都允许”（这家的下一次请求仍会来问）
    if ((found || (j?.files.length && !targets(own.tool, own.input, cwd).length)) && p.decision !== 'deny') p = {...p, decision: 'ask', folders: undefined};
    const pick = (kinds: string[]) => (options.find(o => kinds.includes(o.kind)) || options.find(o => /allow/.test(o.kind) === kinds.some(k => /allow/.test(k))))?.optionId;
    const select = (optionId: string | undefined) => optionId ? {outcome: {outcome: 'selected', optionId}} : {outcome: {outcome: 'cancelled'}};
    const allow = (always: boolean) => select(pick(always ? ['allow_always', 'allow_once'] : ['allow_once']));
    const reject = () => select(pick(['reject_once', 'reject_always']));
    if (p.decision === 'deny') return reject();
    if (p.decision === 'allow') return allow(false);
    // 认不出是读是写的：把提到的文件列出来；一个也没有，又没有工具名，就写明不知道是哪个文件
    const raw = toolCall.rawInput || {}, bare = !Object.keys(raw).length, listed = tc.other && (bare || all.paths.length > 1 || JSON.stringify(raw).length > 400) ? all.paths : [];
    const files = j ? j.files : listed.map((path): AskFile => ({path: locate(path, cwd)?.rel ?? path, changes: []})), unnamed = !!tc.other && !before && !all.paths.length && !all.name && !all.kind && !all.title;
    const change = files.length === 1 ? files[0].changes[0] : undefined, diff = change && j?.moved ? {...change, path: j.input.file_path || change.path} : change, many = files.length > 1 || (files.length > 0 && (!j || !!found || files[0].changes.length > 1));
    // 说过要运行命令的：写明过的命令都写在卡片上，请求里的、之前的通知里的都算。标题只是代理的说法，不当成命令；一条命令也没有时，卡片上写明，等回答时标题也不能变
    const runs = p.kind === 'shell' || all.claims.includes('shell'), shell = p.kind === 'shell' ? {command: all.commands.join('\n')} : {};
    const token: {cancelled?: boolean} = {}; pendingPerm.add(token);
    try {
      const answer = await ask({tool: tc.tool, input: {...(j ? j.input : tc.other && bare ? all.raw ?? {} : tc.input), ...shell}, policy: p.kind === 'other' || tc.other ? {...p, kind: 'other'} : p, reason: unnamed ? '代理没有说明是哪个文件' : p.reason || title || '', diff, title, ...(runs ? {commands: all.commands} : {}), ...(many || (p.kind === 'shell' && files.length) ? {files} : {})});
      // 卡片开着时模式变了：切回了才算数
      if (!await steady() || token.cancelled) return {outcome: {outcome: 'cancelled'}};
      // 判断过的位置有一个换了就不算数；写法定不下位置的，读取没有可核对的
      const spots = [...(j?.spots ?? []), ...(also?.spots ?? [])], since = records.get(toolCall.toolCallId || ''), renamed = runs && !all.commands.length && ![undefined, before?.title, all.title].includes(since?.title), turned = since?.kind === 'execute' && ![before?.kind, toolCall.kind].includes('execute'), kept = !renamed && !turned && spots.every(s => s ? settled(s) : p.kind !== 'write') && !grown(all, merge(since, toolCall), spots, unsaid(since?.searches ?? [], before?.searches ?? []));
      if (answer === 'deny' || !kept) return reject();
      if (answer === 'session') grant(p);
      return allow(false);
    } finally { pendingPerm.delete(token); }
  }
  // 代理请插件读写文件：同样先过保护名单；写入经 Obsidian 的接口（files.read / files.write 由 controller 传进来）
  // 代理给的路径只解析一次（policy.ts 的 locate，再由 judge 换成实际位置）：授权、确认卡片、经 Obsidian 读写和经 Node 读都用这一个位置；定不下来就不读，也不问。
  // Node 只读解析出的位置，不读原样的路径：原样的会按 Obsidian 进程的当前目录解析，落到仓库外（test/check-ai-read-path.mjs 守着这一处）
  async function fsRead({path, line, limit}: {path: string; line?: number; limit?: number}){
    const {p, spots: [loc]} = judge('Read', {file_path: locate(path, cwd)?.at ?? path});
    if (!loc) throw new Error('定不下这个路径指向哪里，不读：' + path);
    if (p.decision === 'deny') throw new Error(p.reason);
    if (p.decision === 'ask') { const a = await ask({tool: 'Read', input: {file_path: loc.at}, policy: p, reason: p.reason}); if (a === 'deny') throw new Error('用户没有同意读取'); if (!settled(loc)) throw new Error('等确认时这个路径换了位置，不读：' + path); if (a === 'session') grant(p); }
    let text = loc.rel !== null ? await files.read(loc.rel) : null;
    if (text === null) { try { text = fs().readFileSync(loc.at, 'utf8'); } catch { throw Object.assign(new Error('找不到文件：' + path), {code: 'ENOENT'}); } }
    if (line || limit) { const rows = text.split('\n'), s = Math.max(0, (line || 1) - 1); text = rows.slice(s, limit ? s + limit : undefined).join('\n'); }
    return {content: text};
  }
  async function fsWrite({path, content}: {path: string; content: string}){
    const {p, input, spots: [loc]} = judge('Write', {file_path: path});
    if (p.decision === 'deny') throw new Error(p.reason);
    if (!loc || loc.rel === null) throw new Error('不能改仓库之外的文件');
    if (p.decision !== 'allow') { const before = await files.read(loc.rel); const a = await ask({tool: 'Write', input: {...input, content}, policy: p, reason: p.reason, diff: {path: input.file_path || path, oldText: before, newText: content}}); if (a === 'deny') throw new Error('用户没有同意写入'); if (!settled(loc)) throw new Error('等确认时这个路径换了位置，不改：' + path); }
    if (closed) throw new Error('对话已经关了，不改：' + path); // 读原文、等确认的时候会话可能被关掉
    await files.write(loc.rel, content); return null;
  }
  function update(said: AcpSessionUpdate){
    // Claude 的通知里没有工具名的，用同一个编号之前记下的
    const known = said._meta?.claudeCode?.toolName || said.name || toolNames.get(said.toolCallId || ''), u = P.claudeRules && known ? canonical({...said, name: said.name || known}, known) : said, k = u.sessionUpdate; if (k === 'tool_call' || k === 'tool_call_update') remember(u);
    if (k === 'agent_message_chunk' && u.content?.type === 'text') { if (u.messageId && msgId && u.messageId !== msgId) flush(); msgId = u.messageId || msgId || 'm'; msgText += u.content.text; onEvent({type: 'delta', text: u.content.text}); }
    else if (k === 'tool_call') { flush(); const tc = asTool(u), name = u._meta?.claudeCode?.toolName || u.name; if (P.claudeRules && u.toolCallId && name) toolNames.set(u.toolCallId, name); onEvent({type: 'tool', id: u.toolCallId, name: tc.tool, input: tc.input, title: u.title}); if (u.status === 'completed' || u.status === 'failed') onEvent({type: 'tool-done', id: u.toolCallId, error: u.status === 'failed'}); }
    else if (k === 'tool_call_update') { if (u.rawInput && Object.keys(u.rawInput).length) { const tc = asTool(u); onEvent({type: 'tool-input', id: u.toolCallId, name: tc.tool, input: tc.input, title: u.title}); } if (u.status === 'completed' || u.status === 'failed') onEvent({type: 'tool-done', id: u.toolCallId, error: u.status === 'failed'}); }
    else if (k === 'available_commands_update') commands = (u.availableCommands || []).map(c => ({name: c.name, description: String(c.description || '').replace(/\s*\((user|project|plugin)\)\s*$/, ''), argumentHint: c.input?.hint || ''}));
    else if (k === 'config_option_update') { adopt(u.configOptions); watch(); }
    else if (k === 'current_mode_update') { if (u.currentModeId) { modeNow = u.currentModeId; heard++; } watch(); }
  }
  // 启动：握手 → 接着以前的会话（resume / load）或新开 → 按默认选模型与思考强度
  async function start(){
    const f = findCommand(P.command);
    if (!f.path) throw Object.assign(new Error(f.error), {code: 'ENOENT'});
    const env = {...process.env}; if (apiKey && P.keyEnv) env[P.keyEnv] = apiKey;
    let replaying = false, stderrTail = '';
    conn = connect({path: f.path, args: P.args, cwd, env,
      onNotify: (method, params) => { if (method === 'session/update' && !replaying && params.update) update(params.update); },
      onRequest: async (method, params) => {
        if (method === 'session/request_permission') return permission(params as {toolCall: AcpToolCall; options: AcpPermissionOption[]});
        if (method === 'fs/read_text_file') return fsRead(params as {path: string; line?: number; limit?: number});
        if (method === 'fs/write_text_file') return fsWrite(params as {path: string; content: string});
        throw Object.assign(new Error('潮线不支持 ' + method), {code: 'NOT_FOUND'});
      },
      onExit: e => { if (!closed) onEvent({type: 'error', message: String(e.message || e) + (stderrTail.trim() ? '：' + stderrTail.trim().split('\n').pop()!.slice(0, 200) : ''), code: e.code}); onEvent({type: 'closed'}); },
      // 代理的 stderr 只是它自己的日志（如 Claude 的 [authStatus]），不当作出错；只留最后几行，代理意外退出时附在提示里
      onStderr: s => { stderrTail = (stderrTail + s).slice(-600); }});
    const init = await conn.call<AcpInitResult>('initialize', CLIENT, 30000);
    if (apiKey && P.keyAuthMethod && (init.authMethods || []).some(a => a.id === P.keyAuthMethod)) {
      await conn.call('authenticate', {methodId: P.keyAuthMethod}, 20000);
    }
    const caps = init.agentCapabilities || {}, meta = P.claudeRules ? {claudeCode: {options: {settings: claudeRules(lists)}}, systemPrompt: {append: claudeNote(cwd)}} : undefined;
    if (P.claudeRules) helpersFirst = ownHelpers(cwd);
    let r: AcpSessionResult | null = null;
    if (resume && caps.sessionCapabilities?.resume) { try { r = await conn.call<AcpSessionResult>('session/resume', {sessionId: resume, cwd, mcpServers: [], _meta: meta}); sessionId = resume; } catch { r = null; } }
    if (!sessionId && resume && caps.loadSession) { replaying = true; try { r = await conn.call<AcpSessionResult>('session/load', {sessionId: resume, cwd, mcpServers: [], _meta: meta}); sessionId = resume; } catch { r = null; } replaying = false; }
    if (!sessionId) { r = await conn.call<AcpSessionResult>('session/new', {cwd, mcpServers: [], _meta: meta}); sessionId = r.sessionId; }
    configs = r?.configOptions || []; legacy = r?.models || null; modeNow = option('mode')?.currentValue ?? r?.modes?.currentModeId;
    let waits = false; // 其他几家：切换请求成了，但回应里没有说现在是什么模式，再等等它的通知
    if (P.askMode && !strict) { const o = option('mode'), want = o ? choose('mode', P.askMode) : r?.modes ? P.askMode : null; switched = heard;
      if (want) try { adopt((await conn.call<{configOptions?: AcpConfigOption[]} | null>(o ? 'session/set_config_option' : 'session/set_mode', {sessionId, ...(o ? {configId: o.id, value: want} : {modeId: want})}))?.configOptions); waits = heard === switched; } catch { /* 代理不认这个模式：保持原样，下面提醒 */ } }
    await setModel(model); await setConfig('thought_level', effort);
    if (strict) await hold(); opened = true;
    onEvent({type: 'init', model: modelLabel(), agent: init.agentInfo?.title || P.name, version: init.agentInfo?.version, sessionId, mcp: []});
    if (waits) void until(() => heard > switched || closed).then(report); else report();
  }
  ready = start().catch((e: ConnError & {rpc?: {code?: number}}) => { const auth = isAuthError(e);
    if (e.code === 'MODE') halt(e); else onEvent({type: 'error', message: e.message, code: e.code || (auth ? 'AUTH' : ''), provider: P}); throw e; });
  ready.catch(() => {});
  return {
    allowed,
    caps: {rewind: false},
    send(text, uuid = crypto.randomUUID()){
      // 出错都在里面接住，变成 result 事件
      void (async () => { const before = stops, turn = {changes: 0}; let t0 = performance.now(); const result = (ok: boolean, error: string, ms = performance.now() - t0) => onEvent({type: 'result', ok, ms, error, uuid});
        try { await ready; } catch { result(false, '', 0); return; }
        t0 = performance.now(); if (!live.length) { msgId = null; msgText = ''; }
        if (strict) {
          try { await hold(); } catch (e) { halt(e as ConnError); return; }
          if (stops !== before) { result(true, '已停下'); return; } // 切换的时候点了停下：这句不发
        }
        live.push(turn); idle = 0;
        try { const r = await conn!.call<{stopReason?: string} | null>('session/prompt', {sessionId, prompt: [{type: 'text', text}]}); flush();
          result(r?.stopReason !== 'refusal', r?.stopReason === 'cancelled' ? '已停下' : r?.stopReason === 'refusal' ? '代理拒绝了这个请求' : r?.stopReason === 'max_tokens' ? '回答太长，被截断了' : ''); }
        catch (e) { flush(); if (!closed) result(false, String((e as Error).message || e)); }
        live.splice(live.indexOf(turn), 1);
      })();
      return uuid;
    },
    setModel: m => ready.then(() => setModel(m)).then(watch).catch(() => {}),
    setEffort: e => ready.then(() => setConfig('thought_level', e)).then(watch).catch(() => {}),
    setMode(m){ perm = m; },
    models: () => ready.then(() => modelList(configs, legacy)).catch(() => []),
    commands: () => ready.then(() => commands).catch(() => []),
    mcp: async () => [],
    async rewindFiles(){ return {canRewind: false, filesChanged: [], error: '通过 ACP 接入时不能还原文件'}; },
    interrupt(){ stops++; for (const t of pendingPerm) t.cancelled = true; if (sessionId) conn?.notify('session/cancel', {sessionId}); return Promise.resolve(); },
    // 代理程序退出之前还有话在路上：关掉以后一律不报
    close(){ closed = true; onEvent = () => {}; for (const t of pendingPerm) t.cancelled = true; conn?.close(); },
  };
}
