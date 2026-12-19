// Antigravity（agy acp）接入与 Gemini CLI 预设移除回归检查：6 家预设与跨平台安装命令、其余 5 家基线不变、
// 存量 gemini 配置 S1 平滑迁移与畸形容错、旧对话跨家 sessionId 清零与无痛重开、Windows/POSIX 路径兜底、
// probe -32000 透出 authRequired 与可选 keyAuthMethod、choose xhigh↔Extra 映射、asTool 后置兜底与既有载荷基线、
// permission 空 optionId 回退 cancelled、Windows 进程树清理、controller commandsCache 切源清空。
// 纯 Node 运行，不启动本机真实代理；路径全部使用虚构盘符 X:/Y: 与 /home/u/vault。
// 夹具载荷形态依据 agy 1.6.1 acp 协议实测（initialize、session/new、tool_call、session/request_permission）。
//   node test/check-ai-agy.mjs
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import * as acp from '../src/ai/acp.ts';
import {asTool, createAcpSession, findCommand, pickOption, PRESETS, probe, PROVIDERS, resolveProvider} from '../src/ai/acp.ts';
import {createAIController} from '../src/ai/controller.ts';
import {HOST} from '../src/host.ts';

let n = 0, bad = 0;
const ok = async (what, fn) => { n++; try { await fn(); } catch (e) { bad++; console.error(`✗ ${what}\n  ${e.message.split('\n').join('\n  ')}`); } };

const origPlatform = Object.getOwnPropertyDescriptor(process, 'platform');
const origEnv = {...process.env};
const origWindow = globalThis.window;

function withPlatform(plat, envPatch, fn) {
  Object.defineProperty(process, 'platform', {value: plat, configurable: true});
  const saved = {...process.env};
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, envPatch);
  try { return fn(); } finally {
    Object.defineProperty(process, 'platform', origPlatform);
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

async function withPlatformAsync(plat, envPatch, fn) {
  Object.defineProperty(process, 'platform', {value: plat, configurable: true});
  const saved = {...process.env};
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, envPatch);
  try { return await fn(); } finally {
    Object.defineProperty(process, 'platform', origPlatform);
    for (const k of Object.keys(process.env)) delete process.env[k];
    Object.assign(process.env, saved);
  }
}

// —— 一、预设、跨平台安装命令、移除 Gemini CLI 与其余 5 家供应商基线不变 ——
await ok('PROVIDERS 共 6 家（已移除 gemini，完整保留 antigravity 及其 Google/GEMINI_API_KEY/gemini-api-key 配置）', () => {
  assert.equal(PROVIDERS.length, 6);
  assert.ok(!PROVIDERS.includes('gemini'), 'PROVIDERS 不应再包含 gemini');
  assert.equal(PRESETS.gemini, undefined, 'PRESETS.gemini 应已移除');
  assert.ok(PROVIDERS.includes('antigravity'));
  assert.deepEqual(PRESETS.antigravity, {
    name: 'Antigravity',
    vendor: 'Google',
    command: 'agy',
    args: ['acp'],
    install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash',
    installWin: 'irm https://antigravity.google/cli/install.ps1 | iex',
    login: 'agy acp --login',
    keyEnv: 'GEMINI_API_KEY',
    keyAuthMethod: 'gemini-api-key',
    askMode: 'default',
  });
  const settingsSrc = fs.readFileSync(path.resolve('src/pages/settings.ts'), 'utf8');
  assert.ok(settingsSrc.includes("'GEMINI.md'"), 'settings.ts 须保留 GEMINI.md 工作说明检测');
  assert.ok(settingsSrc.includes('Antigravity → Google'), 'settings.ts 须保留 Antigravity → Google');
  assert.ok(!settingsSrc.includes('Gemini CLI → Google'), 'settings.ts 不应再列 Gemini CLI → Google');
  assert.ok(!settingsSrc.includes('Gemini CLI、DeepSeek Harness'), 'settings.ts 由谁来拦不应再列 Gemini CLI');
});

await ok('resolveProvider("antigravity") 跨平台返回对应安装命令（install 保持 string）', () => {
  const w = withPlatform('win32', {}, () => resolveProvider('antigravity'));
  assert.equal(typeof w.install, 'string');
  assert.equal(w.install, 'irm https://antigravity.google/cli/install.ps1 | iex');
  assert.equal(w.command, 'agy');
  assert.deepEqual(w.args, ['acp']);
  const u = withPlatform('linux', {}, () => resolveProvider('antigravity'));
  assert.equal(typeof u.install, 'string');
  assert.equal(u.install, 'curl -fsSL https://antigravity.google/cli/install.sh | bash');
});

await ok('其余 5 家供应商预设与 resolveProvider 基线完全不变', () => {
  const BASELINE = {
    claude: {name: 'Claude Agent', vendor: 'Anthropic', command: 'claude-agent-acp', args: [], install: 'npm install -g @agentclientprotocol/claude-agent-acp', login: 'claude auth login', keyEnv: 'ANTHROPIC_API_KEY', claudeRules: true},
    codex: {name: 'Codex', vendor: 'OpenAI', command: 'codex-acp', args: [], install: 'npm install -g @agentclientprotocol/codex-acp', login: 'codex login', keyEnv: 'OPENAI_API_KEY', askMode: 'read-only'},
    codebuddy: {name: 'CodeBuddy', vendor: '腾讯云', command: 'codebuddy', args: ['--acp'], install: 'npm install -g @tencent-ai/codebuddy-code', login: 'codebuddy', keyEnv: 'CODEBUDDY_API_KEY', askMode: 'default'},
    deepseek: {name: 'DeepSeek Harness', vendor: 'DeepSeek', command: 'dsh', args: ['--profile', 'acp'], install: '', login: '', keyEnv: 'DEEPSEEK_API_KEY',
      unverified: {install: '官方说明没有给出安装命令，请按 DeepSeek Harness 自己的说明安装（潮线没有验证过安装办法）', keyEnv: '这个变量名没有在官方文档里确认；不生效时改用它自己的凭据文件（$DSH_HOME/.credentials.yaml 或 .env）'}},
    custom: {name: '自定义', vendor: '', command: '', args: [], install: '', login: '', keyEnv: ''},
  };
  for (const [id, want] of Object.entries(BASELINE)) {
    assert.deepEqual(PRESETS[id], want, `PRESETS.${id} 发生变化`);
    assert.equal(PRESETS[id].keyAuthMethod, undefined);
    for (const plat of ['win32', 'linux']) {
      const r = withPlatform(plat, {}, () => resolveProvider(id));
      assert.equal(r.id, id);
      assert.equal(r.install, want.install);
      assert.equal(r.command, want.command);
      assert.deepEqual(r.args, want.args);
      assert.equal(r.askMode, want.askMode);
      assert.equal(r.keyEnv, want.keyEnv);
    }
  }
});

// —— 二、findCommand() Windows/POSIX 兜底、同目录 .exe 优先、去重与 ENOENT ——
await ok('findCommand Windows：where.exe 失败时依次命中 %LOCALAPPDATA%\\agy\\bin、Programs\\Antigravity、.local\\bin，且同目录 .exe 优先于 .cmd', () => {
  const existing = new Set(['X:\\Local\\agy\\bin\\agy.cmd', 'X:\\Local\\agy\\bin\\agy.exe']);
  let whereOut = null;
  globalThis.window = {
    require: name => ({
      fs: {existsSync: p => existing.has(p), readFileSync() { throw new Error('findCommand 不应读文件内容'); }},
      path: path.win32,
      os: {homedir: () => 'X:\\Users\\u'},
      child_process: {execFileSync() { if (whereOut !== null) return whereOut; throw new Error('where failed'); }},
    })[name],
    setTimeout,
  };
  // 同目录同时有 .cmd 和 .exe（即使 where.exe 先列 .cmd）：.exe 应优先
  whereOut = 'X:\\Local\\agy\\bin\\agy.cmd\r\nX:\\Local\\agy\\bin\\agy.exe\r\n';
  const rSameDir = withPlatform('win32', {APPDATA: 'X:\\AppData', LOCALAPPDATA: 'X:\\Local', USERPROFILE: 'X:\\Users\\u'}, () => findCommand('agy'));
  assert.equal(rSameDir.path, 'X:\\Local\\agy\\bin\\agy.exe', '同目录 .exe 应优先于 .cmd');

  // 跨目录：靠前 PATH 目录的 .cmd 不得被靠后/兜底目录的 .exe 抢先
  existing.clear();
  existing.add('X:\\CustomPath\\agy.cmd');
  existing.add('X:\\Local\\agy\\bin\\agy.exe');
  whereOut = 'X:\\CustomPath\\agy.cmd\r\n';
  const rPathFirst = withPlatform('win32', {APPDATA: 'X:\\AppData', LOCALAPPDATA: 'X:\\Local', USERPROFILE: 'X:\\Users\\u'}, () => findCommand('agy'));
  assert.equal(rPathFirst.path, 'X:\\CustomPath\\agy.cmd', '靠前 PATH 目录的 .cmd 不得被靠后兜底目录的 .exe 抢先');

  // where.exe 失败时依次命中兜底目录
  whereOut = null;
  existing.clear();
  existing.add('X:\\Local\\agy\\bin\\agy.exe');
  const r1 = withPlatform('win32', {APPDATA: 'X:\\AppData', LOCALAPPDATA: 'X:\\Local', USERPROFILE: 'X:\\Users\\u'}, () => findCommand('agy'));
  assert.equal(r1.path, 'X:\\Local\\agy\\bin\\agy.exe');

  existing.clear();
  existing.add('X:\\Local\\Programs\\Antigravity\\agy.exe');
  const r2 = withPlatform('win32', {APPDATA: 'X:\\AppData', LOCALAPPDATA: 'X:\\Local', USERPROFILE: 'X:\\Users\\u'}, () => findCommand('agy'));
  assert.equal(r2.path, 'X:\\Local\\Programs\\Antigravity\\agy.exe');

  existing.clear();
  existing.add('X:\\Users\\u\\.local\\bin\\agy.exe');
  const r3 = withPlatform('win32', {APPDATA: 'X:\\AppData', LOCALAPPDATA: 'X:\\Local', USERPROFILE: 'X:\\Users\\u'}, () => findCommand('agy'));
  assert.equal(r3.path, 'X:\\Users\\u\\.local\\bin\\agy.exe');

  // 既有 npm .cmd 命令不受影响
  existing.clear();
  existing.add('X:\\AppData\\npm\\claude-agent-acp.cmd');
  const r4 = withPlatform('win32', {APPDATA: 'X:\\AppData', LOCALAPPDATA: 'X:\\Local', USERPROFILE: 'X:\\Users\\u'}, () => findCommand('claude-agent-acp'));
  assert.equal(r4.path, 'X:\\AppData\\npm\\claude-agent-acp.cmd');

  // 找不到时返回错误
  existing.clear();
  const r5 = withPlatform('win32', {APPDATA: 'X:\\AppData', LOCALAPPDATA: 'X:\\Local', USERPROFILE: 'X:\\Users\\u'}, () => findCommand('agy'));
  assert.equal(r5.path, null);
  assert.match(r5.error || '', /没有找到 agy/);
});

await ok('findCommand POSIX：which 失败时命中 ~/.local/bin/agy', () => {
  const existing = new Set(['/home/u/.local/bin/agy']);
  globalThis.window = {
    require: name => ({
      fs: {existsSync: p => existing.has(p), readFileSync() { throw new Error('不读文件'); }},
      path: path.posix,
      os: {homedir: () => '/home/u'},
      child_process: {execFileSync() { throw new Error('which failed'); }},
    })[name],
    setTimeout,
  };
  const r = withPlatform('linux', {}, () => findCommand('agy'));
  assert.equal(r.path, '/home/u/.local/bin/agy');
});

// —— 三、pickOption (choose) 思考强度映射与既有基线 ——
await ok('pickOption：thought_level 支持 xhigh ↔ Extra/extra/extra_high，其余档位与类别保持原行为', () => {
  // 实测 agy 1.6.1 形态：value 为 xhigh，name 为 Extra
  const agyOpt = {id: 'thought_level', category: 'thought_level', options: [
    {value: 'low', name: 'Low'}, {value: 'medium', name: 'Medium'}, {value: 'high', name: 'High'}, {value: 'xhigh', name: 'Extra'},
  ]};
  assert.equal(pickOption(agyOpt, 'thought_level', 'xhigh'), 'xhigh');
  assert.equal(pickOption(agyOpt, 'thought_level', 'Extra'), 'xhigh');
  assert.equal(pickOption(agyOpt, 'thought_level', 'high'), 'high');
  assert.equal(pickOption(agyOpt, 'thought_level', 'low'), 'low');

  // 变体形态：value 为 Extra 或 extra_high
  const extraValOpt = {id: 'thought_level', category: 'thought_level', options: [
    {value: 'low', name: 'Low'}, {value: 'medium', name: 'Medium'}, {value: 'high', name: 'High'}, {value: 'Extra', name: 'Extra'},
  ]};
  assert.equal(pickOption(extraValOpt, 'thought_level', 'xhigh'), 'Extra');
  const snakeValOpt = {id: 'thought_level', category: 'thought_level', options: [
    {value: 'low'}, {value: 'medium'}, {value: 'high'}, {value: 'extra_high'},
  ]};
  assert.equal(pickOption(snakeValOpt, 'thought_level', 'xhigh'), 'extra_high');

  // 非目标类别与既有供应商子串匹配不变
  const modeOpt = {id: 'mode', category: 'mode', options: [{value: 'default'}, {value: 'accept-edits'}, {value: 'auto'}, {value: 'plan'}]};
  assert.equal(pickOption(modeOpt, 'mode', 'default'), 'default');
  const codexModeOpt = {id: 'mode', category: 'mode', options: [{value: 'read-only'}, {value: 'agent'}]};
  assert.equal(pickOption(codexModeOpt, 'mode', 'read-only'), 'read-only');
  const modelOpt = {id: 'model', category: 'model', options: [{value: 'claude-sonnet-4-5', name: 'Sonnet'}]};
  assert.equal(pickOption(modelOpt, 'model', 'sonnet'), 'claude-sonnet-4-5');
});

// —— 四、asTool() 后置兜底与既有 Claude/Codex 载荷基线 ——
await ok('asTool：覆盖 Antigravity 实测载荷与后置兜底字段（Path/Content/TargetFile/AbsolutePath/SearchPath/CommandLine）', () => {
  // 实测 agy write_file
  const w1 = asTool({name: 'write_file', kind: 'edit', rawInput: {Path: 'X:\\Vault\\想法\\a.md', Content: 'hello', Overwrite: true}});
  assert.equal(w1.tool, 'Write');
  assert.equal(w1.input.file_path, 'X:\\Vault\\想法\\a.md');
  assert.equal(w1.input.content, 'hello');

  // 实测 agy run_command（无 kind 仅靠工具名 + CommandLine）
  const c1 = asTool({name: 'run_command', rawInput: {CommandLine: 'echo probe-cmd'}, title: 'Echo'});
  assert.equal(c1.tool, 'Bash');
  assert.equal(c1.input.command, 'echo probe-cmd');

  // 实测 agy read_file
  const r1 = asTool({name: 'read_file', rawInput: {Path: 'X:\\Vault\\日记\\2026-12-19.md'}});
  assert.equal(r1.tool, 'Read');
  assert.equal(r1.input.file_path, 'X:\\Vault\\日记\\2026-12-19.md');

  // 兜底字段 TargetFile / AbsolutePath / SearchPath / DirectoryPath
  const w2 = asTool({name: 'replace_file_content', rawInput: {TargetFile: 'X:\\Vault\\潮线\\配置.md'}});
  assert.equal(w2.tool, 'Write');
  assert.equal(w2.input.file_path, 'X:\\Vault\\潮线\\配置.md');

  const r2 = asTool({name: 'view_file', rawInput: {AbsolutePath: 'Y:\\outside\\secret.txt'}});
  assert.equal(r2.tool, 'Read');
  assert.equal(r2.input.file_path, 'Y:\\outside\\secret.txt');

  const s1 = asTool({name: 'grep_search', rawInput: {SearchPath: 'X:\\Vault\\日记'}});
  assert.equal(s1.tool, 'Grep');
  assert.equal(s1.input.path, 'X:\\Vault\\日记');

  const s2 = asTool({name: 'list_dir', rawInput: {DirectoryPath: 'X:\\Vault\\人物'}});
  assert.equal(s2.tool, 'Grep');
  assert.equal(s2.input.path, 'X:\\Vault\\人物');
});

await ok('asTool：既有 Claude/Codex 载荷提取路径与优先级完全不变', () => {
  // file_path 优先于 Path/TargetFile
  const e1 = asTool({_meta: {claudeCode: {toolName: 'Edit'}}, kind: 'edit', rawInput: {file_path: 'X:\\Vault\\想法\\keep.md', Path: 'X:\\Vault\\other.md', TargetFile: 'X:\\Vault\\other2.md'}});
  assert.equal(e1.tool, 'Edit');
  assert.equal(e1.input.file_path, 'X:\\Vault\\想法\\keep.md');

  // command / cmd / argv 优先于 CommandLine
  const b1 = asTool({name: 'Bash', kind: 'execute', rawInput: {command: 'ls -la', CommandLine: 'ignored'}});
  assert.equal(b1.tool, 'Bash');
  assert.equal(b1.input.command, 'ls -la');

  const b2 = asTool({kind: 'execute', rawInput: {argv: ['git', 'status'], CommandLine: 'ignored'}});
  assert.equal(b2.tool, 'Bash');
  assert.equal(b2.input.command, 'git status');

  // MCP 工具与未知工具保持原样
  const m1 = asTool({name: 'mcp__srv__tool', rawInput: {x: 1}});
  assert.equal(m1.tool, 'mcp__srv__tool');
  assert.equal(m1.other, undefined);

  const o1 = asTool({name: 'unknown_tool', rawInput: {a: 1}});
  assert.equal(o1.tool, 'unknown_tool');
  assert.equal(o1.other, true);
});

// —— 五、假 ACP 进程工厂（测试 probe、authenticate、createAcpSession、permission、taskkill） ——
function makeFakeEnv(cfg = {}) {
  const {onClientRpc, existPaths = ['X:\\Local\\agy\\bin\\agy.exe'], onTaskkill} = cfg;
  const pid = 'pid' in cfg ? cfg.pid : 4242;
  const exist = new Set(existPaths);
  const spawns = [];
  const taskkills = [];
  let childOut = [], exitListeners = [], childKillCount = 0;
  const replies = new Map();
  let reqSeq = 0;

  const sendFromAgent = m => {
    const line = typeof m === 'string' ? m : JSON.stringify(m);
    for (const f of childOut) f(line + '\n');
  };
  const agentRequest = (method, params) => new Promise(resolve => {
    const id = 'srv-' + (++reqSeq);
    replies.set(id, resolve);
    sendFromAgent({jsonrpc: '2.0', id, method, params});
  });

  const child = {
    pid,
    stdout: {setEncoding() {}, on(ev, f) { if (ev === 'data') childOut.push(f); }},
    stderr: {setEncoding() {}, on() {}},
    on(ev, f) { if (ev === 'exit') exitListeners.push(f); },
    kill() { childKillCount++; },
    stdin: {
      end() {},
      write(chunk) {
        for (const line of String(chunk).split('\n').map(s => s.trim()).filter(Boolean)) {
          const m = JSON.parse(line);
          if (m.method === undefined && replies.has(m.id)) {
            const cb = replies.get(m.id); replies.delete(m.id); cb(m);
          } else {
            setImmediate(() => onClientRpc(m, sendFromAgent, child));
          }
        }
      },
    },
  };

  globalThis.window = {
    require: name => ({
      fs: {existsSync: p => exist.has(p), readFileSync: p => 'mock:' + p},
      path: path.win32,
      os: {homedir: () => 'X:\\Users\\u'},
      child_process: {
        execFileSync() { throw new Error('where not found'); },
        spawn(cmd, args, opts) {
          if (/taskkill(\.exe)?$/i.test(String(cmd))) {
            const handlers = new Map();
            const tk = {
              on(ev, f) { handlers.set(ev, f); return tk; },
              kill() {},
              emit(ev, val) {
                const fn = handlers.get(ev);
                if (fn) fn(val);
                else if (ev === 'error') throw val; // 模拟 Node EventEmitter 无 error 监听时抛出未捕获异常
              },
            };
            const rec = {cmd, args, opts, tk};
            taskkills.push(rec);
            if (onTaskkill) return onTaskkill(rec);
            return tk;
          }
          spawns.push({cmd, args, opts});
          return child;
        },
      },
    })[name],
    setTimeout: (f, ms) => setTimeout(f, ms).unref(),
  };
  const emitExit = code => { for (const f of exitListeners) f(code); };
  return {spawns, taskkills, agentRequest, sendFromAgent, emitExit, isKilled: () => childKillCount > 0, killCount: () => childKillCount};
}

// —— 六、probe()：正常握手、-32000 透出 authRequired、畸形行容错、apiKey 触发 authenticate ——
await ok('probe(models: true)：-32000 透出 authRequired: true 且不静默吞错', async () => {
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
    const fake = makeFakeEnv({
      onClientRpc(m, reply) {
        if (m.method === 'initialize') {
          reply('not-valid-json-garbage'); // 畸形行应被安全忽略
          reply({jsonrpc: '2.0', id: m.id, result: {protocolVersion: 1, agentInfo: {name: 'Antigravity ACP Server', version: '1.6.1'}, authMethods: [{id: 'oauth-personal', name: 'Continue with Google'}, {id: 'gemini-api-key', name: 'Gemini API key'}]}});
        } else if (m.method === 'session/new') {
          reply({jsonrpc: '2.0', id: m.id, error: {code: -32000, message: 'Authentication required'}});
        }
      },
    });
    const res = await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', models: true});
    assert.equal(res.ok, true);
    assert.equal(res.authRequired, true);
    assert.equal(res.models, null);
    assert.equal(res.name, 'Antigravity ACP Server');
    assert.equal(res.version, '1.6.1');
    assert.equal(fake.taskkills.length, 1, 'probe 结束关闭时应在 Windows 清理子进程树');
    assert.deepEqual(fake.taskkills[0].args, ['/PID', '4242', '/T', '/F']);
  });
});

await ok('probe(models: true)：显式 apiKey 触发 authenticate(gemini-api-key) 并返回模型；无 apiKey 不调 authenticate', async () => {
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
    const methods = [];
    const fake = makeFakeEnv({
      onClientRpc(m, reply) {
        methods.push(m.method);
        if (m.method === 'initialize') {
          reply({jsonrpc: '2.0', id: m.id, result: {protocolVersion: 1, agentInfo: {name: 'Antigravity ACP Server', version: '1.6.1'}, authMethods: [{id: 'oauth-personal'}, {id: 'gemini-api-key'}]}});
        } else if (m.method === 'authenticate') {
          assert.deepEqual(m.params, {methodId: 'gemini-api-key'});
          reply({jsonrpc: '2.0', id: m.id, result: {}});
        } else if (m.method === 'session/new') {
          reply({jsonrpc: '2.0', id: m.id, result: {sessionId: 's-key', configOptions: [{id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{value: 'gemini-4-neon', name: 'Gemini Neon'}]}]}});
        }
      },
    });
    const res = await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', apiKey: 'test-key-placeholder', models: true});
    assert.equal(res.ok, true);
    assert.equal(res.authRequired, undefined);
    assert.deepEqual(res.models, [{value: 'gemini-4-neon', name: 'Gemini Neon'}]);
    assert.deepEqual(methods, ['initialize', 'authenticate', 'session/new']);
    assert.equal(fake.spawns[0].opts.env.GEMINI_API_KEY, 'test-key-placeholder');

    // 不传 apiKey 时不调 authenticate
    methods.length = 0;
    const res2 = await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', models: true});
    assert.equal(res2.ok, true);
    assert.deepEqual(methods, ['initialize', 'session/new']);
  });
});

await ok('probe(models: true)：显式 apiKey 且 authenticate 抛鉴权错误时返回 authRequired: true 且不回退调用 session/new', async () => {
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
    const methods = [];
    makeFakeEnv({
      onClientRpc(m, reply) {
        methods.push(m.method);
        if (m.method === 'initialize') {
          reply({jsonrpc: '2.0', id: m.id, result: {protocolVersion: 1, agentInfo: {name: 'Antigravity ACP Server', version: '1.6.1'}, authMethods: [{id: 'oauth-personal'}, {id: 'gemini-api-key'}]}});
        } else if (m.method === 'authenticate') {
          reply({jsonrpc: '2.0', id: m.id, error: {code: -32000, message: 'Invalid API key'}});
        } else if (m.method === 'session/new') {
          reply({jsonrpc: '2.0', id: m.id, result: {sessionId: 'should-not-fallback', configOptions: [{id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{value: 'gemini-4-neon', name: 'Gemini Neon'}]}]}});
        }
      },
    });
    const res = await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', apiKey: 'bad-key-placeholder', models: true});
    assert.equal(res.ok, true);
    assert.equal(res.authRequired, true);
    assert.equal(res.models, null);
    assert.deepEqual(methods, ['initialize', 'authenticate'], 'authenticate 鉴权失败后不得回退调用 session/new');
  });
});

await ok('Windows close()：走 taskkill 时不抢杀父 PID，捕获 error/非零 exit/sync throw、严检正整数 PID 并优先 SystemRoot 绝对路径', async () => {
  const initRpc = (m, reply) => {
    if (m.method === 'initialize') reply({jsonrpc: '2.0', id: m.id, result: {protocolVersion: 1, agentInfo: {name: 'Antigravity ACP Server', version: '1.6.1'}}});
  };
  // 合法正整数 PID 走 taskkill，不得同步调 child.kill()；退出码 0 时不调 child.kill()
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local', SystemRoot: 'X:\\Windows'}, async () => {
    const fake = makeFakeEnv({
      pid: 4242,
      existPaths: ['X:\\Local\\agy\\bin\\agy.exe', 'X:\\Windows\\System32\\taskkill.exe'],
      onClientRpc: initRpc,
    });
    await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', models: false});
    assert.equal(fake.taskkills.length, 1);
    assert.equal(fake.taskkills[0].cmd, 'X:\\Windows\\System32\\taskkill.exe', '存在 SystemRoot\\System32\\taskkill.exe 时优先绝对路径');
    assert.equal(fake.killCount(), 0, '走 taskkill 时禁止同步调 child.kill() 抢杀父 PID');
    fake.taskkills[0].tk.emit('exit', 0);
    assert.equal(fake.killCount(), 0, 'taskkill 退出码 0 时不调 child.kill()');
  });

  // taskkill 发射异步 error（ENOENT）时零未捕获异常并回退 child.kill()
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
    const fake = makeFakeEnv({pid: 4242, onClientRpc: initRpc});
    await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', models: false});
    assert.equal(fake.taskkills.length, 1);
    assert.equal(fake.taskkills[0].cmd, 'taskkill');
    assert.equal(fake.killCount(), 0);
    fake.taskkills[0].tk.emit('error', Object.assign(new Error('spawn taskkill ENOENT'), {code: 'ENOENT'}));
    assert.equal(fake.killCount(), 1, 'taskkill 异步 error 须捕获并回退 child.kill()');
  });

  // taskkill 非零退出码且 !exited 时回退 child.kill()；若 child 已 exited 则不重复调
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
    const fake1 = makeFakeEnv({pid: 4242, onClientRpc: initRpc});
    await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', models: false});
    fake1.taskkills[0].tk.emit('exit', 128);
    assert.equal(fake1.killCount(), 1, 'taskkill 非零 exit 且 !exited 时回退 child.kill()');

    const fake2 = makeFakeEnv({pid: 4242, onClientRpc: initRpc});
    await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', models: false});
    fake2.emitExit(0);
    fake2.taskkills[0].tk.emit('exit', 128);
    assert.equal(fake2.killCount(), 0, 'child 已退出时 taskkill 非零 exit 不重复调 child.kill()');
  });

  // taskkill 同步 throw 时回退 child.kill()
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
    const fake = makeFakeEnv({
      pid: 4242,
      onClientRpc: initRpc,
      onTaskkill() { throw new Error('sync spawn failure'); },
    });
    await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', models: false});
    assert.equal(fake.killCount(), 1, 'taskkill 同步 throw 应回退 child.kill()');
  });

  // 非法 PID（0 / 负数 / 浮点 1.5 / NaN / Infinity / undefined）不调 taskkill 直接回退 child.kill()
  for (const badPid of [0, -5, 1.5, Number.NaN, Number.POSITIVE_INFINITY, undefined]) {
    await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
      const fake = makeFakeEnv({pid: badPid, onClientRpc: initRpc});
      await probe(resolveProvider('antigravity'), {cwd: 'X:\\Vault', models: false});
      assert.equal(fake.taskkills.length, 0, `非法 PID ${String(badPid)} 不应调 taskkill`);
      assert.equal(fake.killCount(), 1, `非法 PID ${String(badPid)} 应直接回退 child.kill()`);
    });
  }
});

// —— 七、createAcpSession：askMode=default、thought_level=xhigh、权限边界、空 optionId 回退、PR #27、close ——
await ok('createAcpSession(antigravity)：自动切 default + xhigh、noWrite/只读/确认卡/空 optionId 回退与 PR #27 路径保护', async () => {
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
    const setCalls = [];
    const fake = makeFakeEnv({
      onClientRpc(m, reply) {
        if (m.method === 'initialize') {
          reply({jsonrpc: '2.0', id: m.id, result: {protocolVersion: 1, agentInfo: {name: 'Antigravity ACP Server', version: '1.6.1'}, authMethods: [{id: 'oauth-personal'}]}});
        } else if (m.method === 'session/new') {
          reply({jsonrpc: '2.0', id: m.id, result: {
            sessionId: 's-agy',
            configOptions: [
              {id: 'model', category: 'model', currentValue: 'gemini-4-neon', options: [{value: 'gemini-4-neon', name: 'Gemini Neon'}]},
              {id: 'thought_level', category: 'thought_level', currentValue: 'high', options: [{value: 'low', name: 'Low'}, {value: 'medium', name: 'Medium'}, {value: 'high', name: 'High'}, {value: 'Extra', name: 'Extra'}]},
              {id: 'mode', category: 'mode', currentValue: 'auto', options: [{value: 'default', name: 'Default'}, {value: 'accept-edits', name: 'Accept edits'}, {value: 'auto', name: 'Auto'}]},
            ],
          }});
        } else if (m.method === 'session/set_config_option') {
          setCalls.push(m.params);
          reply({jsonrpc: '2.0', id: m.id, result: {}});
        }
      },
    });
    const events = [], asks = [];
    let askAnswer = 'once';
    const session = createAcpSession({
      provider: resolveProvider('antigravity'),
      cwd: 'X:\\Vault',
      effort: 'xhigh',
      mode: 'confirm',
      lists: {askRead: ['日记/', '人物/'], noWrite: ['.obsidian/', '潮线/配置.md'], autoWrite: []},
      onEvent: e => events.push(e),
      ask: async req => { asks.push(req); return askAnswer; },
      files: {read: async rel => rel === '想法/a.md' ? 'ok' : null, write: async () => null},
    });
    for (let i = 0; i < 50 && !events.some(e => e.type === 'init' || e.type === 'error'); i++) await new Promise(r => setTimeout(r, 10));
    assert.ok(events.some(e => e.type === 'init'), '应初始化成功');
    assert.deepEqual(setCalls, [
      {sessionId: 's-agy', configId: 'mode', value: 'default'},
      {sessionId: 's-agy', configId: 'thought_level', value: 'Extra'},
    ]);

    const agyOpts = [{optionId: 'allow', name: 'Allow', kind: 'allow_once'}, {optionId: 'deny', name: 'Deny', kind: 'reject_once'}];

    // noWrite：潮线/配置.md 与 .obsidian/ 直接拒写，不弹确认卡
    const denyCfg = await fake.agentRequest('session/request_permission', {
      sessionId: 's-agy',
      toolCall: {name: 'write_file', kind: 'edit', rawInput: {Path: 'X:\\Vault\\潮线\\配置.md', Content: 'bad'}},
      options: agyOpts,
    });
    assert.deepEqual(denyCfg.result, {outcome: {outcome: 'selected', optionId: 'deny'}});
    assert.equal(asks.length, 0);

    const denyObs = await fake.agentRequest('session/request_permission', {
      sessionId: 's-agy',
      toolCall: {name: 'replace_file_content', rawInput: {TargetFile: 'X:\\Vault\\.obsidian\\app.json'}},
      options: agyOpts,
    });
    assert.deepEqual(denyObs.result, {outcome: {outcome: 'selected', optionId: 'deny'}});
    assert.equal(asks.length, 0);

    // 确认档写普通笔记：弹问 -> 拒写返 deny，同意返 allow
    askAnswer = 'deny';
    const askDeny = await fake.agentRequest('session/request_permission', {
      sessionId: 's-agy',
      toolCall: {name: 'write_file', kind: 'edit', rawInput: {Path: 'X:\\Vault\\想法\\a.md', Content: 'new'}},
      options: agyOpts,
    });
    assert.equal(asks.length, 1);
    assert.deepEqual(askDeny.result, {outcome: {outcome: 'selected', optionId: 'deny'}});

    askAnswer = 'once';
    const askAllow = await fake.agentRequest('session/request_permission', {
      sessionId: 's-agy',
      toolCall: {name: 'write_file', kind: 'edit', rawInput: {Path: 'X:\\Vault\\想法\\a.md', Content: 'new'}},
      options: agyOpts,
    });
    assert.equal(asks.length, 2);
    assert.deepEqual(askAllow.result, {outcome: {outcome: 'selected', optionId: 'allow'}});

    // run_command 提到受保护目录：识别到 folders=['日记/']
    const askCmd = await fake.agentRequest('session/request_permission', {
      sessionId: 's-agy',
      toolCall: {name: 'run_command', kind: 'execute', rawInput: {CommandLine: 'cat 日记/2026-12-19.md'}},
      options: agyOpts,
    });
    assert.equal(asks.length, 3);
    assert.ok(asks[2].policy.folders?.includes('日记/'));
    assert.deepEqual(askCmd.result, {outcome: {outcome: 'selected', optionId: 'allow'}});

    // 只读档：拒写与拒执行命令，不弹确认卡
    session.setMode('read');
    const roWrite = await fake.agentRequest('session/request_permission', {
      sessionId: 's-agy',
      toolCall: {name: 'write_file', kind: 'edit', rawInput: {Path: 'X:\\Vault\\想法\\a.md', Content: 'x'}},
      options: agyOpts,
    });
    assert.deepEqual(roWrite.result, {outcome: {outcome: 'selected', optionId: 'deny'}});
    const roCmd = await fake.agentRequest('session/request_permission', {
      sessionId: 's-agy',
      toolCall: {name: 'run_command', kind: 'execute', rawInput: {CommandLine: 'echo hi'}},
      options: agyOpts,
    });
    assert.deepEqual(roCmd.result, {outcome: {outcome: 'selected', optionId: 'deny'}});
    assert.equal(asks.length, 3);

    // 空 options / pick() 失配回退 cancelled
    const emptyOptRes = await fake.agentRequest('session/request_permission', {
      sessionId: 's-agy',
      toolCall: {name: 'write_file', kind: 'edit', rawInput: {Path: 'X:\\Vault\\潮线\\配置.md'}},
      options: [],
    });
    assert.deepEqual(emptyOptRes.result, {outcome: {outcome: 'cancelled'}});

    // PR #27 路径不变量：fs/read_text_file 拦截盘符相对路径与仓库外读取
    const driveRel = await fake.agentRequest('fs/read_text_file', {sessionId: 's-agy', path: 'Y:secret.txt'});
    assert.match(driveRel.error?.message || '', /定不下/);

    askAnswer = 'deny';
    const outsideDeny = await fake.agentRequest('fs/read_text_file', {sessionId: 's-agy', path: 'Y:\\outside\\secret.txt'});
    assert.match(outsideDeny.error?.message || '', /用户没有同意读取/);

    session.close();
    assert.equal(fake.taskkills.length, 1);
    assert.deepEqual(fake.taskkills[0].args, ['/PID', '4242', '/T', '/F']);
  });
});

// —— 八、controller.ts：切换供应商清空 commandsCache 且不锁死空数组 ——
await ok('controller.ts：切换供应商清空 commandsCache，且首次空命令列表不永久锁死缓存', async () => {
  const prevProviders = HOST.aiProviders;
  const listeners = new Map();
  let lastMenuOpts = [];
  class MiniEl {
    constructor(tag = 'div') { this.tagName = tag; this.attrs = new Map(); this.children = []; this.ownerDocument = miniDoc; this.nodeType = 1; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    get lastChild() { return this.children.at(-1) ?? null; }
    append(...cs) { for (const c of cs) { if (c?.nodeType === 11) this.children.push(...c.children); else this.children.push(c); } }
    appendChild(c) { this.append(c); return c; }
    remove() {}
    getClientRects() { return []; }
  }
  const miniDoc = {
    createElement: t => new MiniEl(t),
    createElementNS: (_, t) => new MiniEl(t),
    createTextNode: s => ({nodeType: 3, data: s, appendData(x) { this.data += x; }}),
    createDocumentFragment: () => Object.assign(new MiniEl('#frag'), {nodeType: 11}),
  };
  const handoffForm = Object.assign(new MiniEl('form'), {
    append(...nodes) {
      lastMenuOpts = [];
      const walk = el => {
        if (!el) return;
        if (el.attrs?.has('data-command')) lastMenuOpts.push(el.attrs.get('data-command'));
        for (const c of el.children || []) walk(c);
      };
      for (const nd of nodes) walk(nd);
    },
  });
  const root = {
    ownerDocument: miniDoc,
    querySelector: sel => sel === '#handoff-form' ? handoffForm : null,
  };
  const d = {ai: {thread: [], model: 'Claude Agent · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: true}}};
  const view = {
    root,
    lower: {data: d},
    frame: {feedback() {}},
    frames() {},
    registerDomEvent(_el, ev, fn) { listeners.set(ev, fn); },
  };
  const plugin = {
    settings: {ai: {enabled: true, provider: 'claude', effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'}},
    index: {config: {ai: {askRead: ['日记/'], noWrite: ['潮线/配置.md'], autoWrite: []}}, source: {files: () => []}},
    vaultRoot: () => 'X:\\Vault',
    localStore: {load: () => [], save() {}},
    aiApiKey: () => '',
    aiModels: () => null,
    aiProviderInfo: id => resolveProvider(id),
  };
  let claudeCmdCalls = 0;
  const created = [];
  const provider = {
    caps: {rewind: false},
    create({providerId}) {
      created.push(providerId);
      return {
        allowed: new Set(),
        caps: {rewind: false},
        send: () => 'u1',
        setModel: async () => {},
        setEffort: async () => {},
        setMode() {},
        models: async () => [],
        commands: async () => {
          if (providerId === 'claude') {
            claudeCmdCalls++;
            // 第 1 次返回空数组（模拟异步通知尚未到达），第 2 次返回真实命令
            return claudeCmdCalls === 1 ? [] : [{name: 'claude-only', description: 'from claude', argumentHint: ''}];
          }
          return [{name: 'agy-only', description: 'from antigravity', argumentHint: ''}];
        },
        mcp: async () => [],
        rewindFiles: async () => ({canRewind: false, filesChanged: [], error: ''}),
        interrupt: async () => {},
        close() {},
      };
    },
  };
  const origMO = globalThis.MutationObserver;
  const origRAF = globalThis.window?.requestAnimationFrame;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.window = {
    setTimeout: (f, ms) => setTimeout(f, ms).unref(),
    clearTimeout: id => clearTimeout(id),
    requestAnimationFrame: () => 0,
  };
  HOST.aiProviders = () => ({claude: ['Claude Agent', ['默认']], antigravity: ['Antigravity', ['默认']]});
  try {
    const ctl = createAIController({view, plugin, provider});
    const onInput = listeners.get('input');
    const fakeInput = {id: 'handoff-input', value: '/', selectionStart: 1};

    // 第 1 次输入 /：claude 返回 []，不应永久锁死
    onInput({target: fakeInput});
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(lastMenuOpts, []);

    // 第 2 次输入 /：重新请求并拿到 claude-only
    onInput({target: fakeInput});
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(lastMenuOpts, ['claude-only']);

    // 切换到 Antigravity 并发送一句 -> closeSession() 清空 commandsCache
    d.ai.model = 'Antigravity · 默认';
    ctl.send('hello', d);
    assert.deepEqual(created, ['claude', 'antigravity']);

    // 再次输入 /：拿到 agy-only，绝不残留 claude-only
    lastMenuOpts = [];
    onInput({target: fakeInput});
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(lastMenuOpts, ['agy-only']);

    ctl.close();
  } finally {
    HOST.aiProviders = prevProviders;
    globalThis.MutationObserver = origMO;
    if (origRAF && globalThis.window) globalThis.window.requestAnimationFrame = origRAF;
  }
});

await ok('controller.ts：慢速供应商 A 的 commands() 在切源后延迟 resolve 不得回写污染供应商 B 的 commandsCache', async () => {
  const prevProviders = HOST.aiProviders;
  const listeners = new Map();
  let lastMenuOpts = [];
  class MiniEl {
    constructor(tag = 'div') { this.tagName = tag; this.attrs = new Map(); this.children = []; this.ownerDocument = miniDoc; this.nodeType = 1; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    get lastChild() { return this.children.at(-1) ?? null; }
    append(...cs) { for (const c of cs) { if (c?.nodeType === 11) this.children.push(...c.children); else this.children.push(c); } }
    appendChild(c) { this.append(c); return c; }
    remove() {}
    getClientRects() { return []; }
  }
  const miniDoc = {
    createElement: t => new MiniEl(t),
    createElementNS: (_, t) => new MiniEl(t),
    createTextNode: s => ({nodeType: 3, data: s, appendData(x) { this.data += x; }}),
    createDocumentFragment: () => Object.assign(new MiniEl('#frag'), {nodeType: 11}),
  };
  const handoffForm = Object.assign(new MiniEl('form'), {
    append(...nodes) {
      lastMenuOpts = [];
      const walk = el => {
        if (!el) return;
        if (el.attrs?.has('data-command')) lastMenuOpts.push(el.attrs.get('data-command'));
        for (const c of el.children || []) walk(c);
      };
      for (const nd of nodes) walk(nd);
    },
  });
  const root = {ownerDocument: miniDoc, querySelector: sel => sel === '#handoff-form' ? handoffForm : null};
  const d = {ai: {thread: [], model: 'Claude Agent · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: true}}};
  const view = {root, lower: {data: d}, frame: {feedback() {}}, frames() {}, registerDomEvent(_el, ev, fn) { listeners.set(ev, fn); }};
  const plugin = {
    settings: {ai: {enabled: true, provider: 'claude', effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'}},
    index: {config: {ai: {askRead: ['日记/'], noWrite: ['潮线/配置.md'], autoWrite: []}}, source: {files: () => []}},
    vaultRoot: () => 'X:\\Vault',
    localStore: {load: () => [], save() {}},
    aiApiKey: () => '',
    aiModels: () => null,
    aiProviderInfo: id => resolveProvider(id),
  };
  let resolveSlowA = null;
  const provider = {
    caps: {rewind: false},
    create({providerId}) {
      return {
        allowed: new Set(),
        caps: {rewind: false},
        send: () => 'u1',
        setModel: async () => {},
        setEffort: async () => {},
        setMode() {},
        models: async () => [],
        commands: () => providerId === 'claude'
          ? new Promise(r => { resolveSlowA = r; })
          : Promise.resolve([{name: 'from-agy-b', description: 'b', argumentHint: ''}]),
        mcp: async () => [],
        rewindFiles: async () => ({canRewind: false, filesChanged: [], error: ''}),
        interrupt: async () => {},
        close() {},
      };
    },
  };
  const origMO = globalThis.MutationObserver;
  const origRAF = globalThis.window?.requestAnimationFrame;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.window = {
    setTimeout: (f, ms) => setTimeout(f, ms).unref(),
    clearTimeout: id => clearTimeout(id),
    requestAnimationFrame: () => 0,
  };
  HOST.aiProviders = () => ({claude: ['Claude Agent', ['默认']], antigravity: ['Antigravity', ['默认']]});
  try {
    const ctl = createAIController({view, plugin, provider});
    const onInput = listeners.get('input');
    const fakeInput = {id: 'handoff-input', value: '/', selectionStart: 1};

    // 1. 供应商 A 开始拉取 / 命令（尚未 resolve）
    onInput({target: fakeInput});
    await new Promise(r => setTimeout(r, 10));
    assert.ok(resolveSlowA, '供应商 A 的 commands() 应在途');

    // 2. 在途期间切换到供应商 B（触发 closeSession 清缓存）
    d.ai.model = 'Antigravity · 默认';
    ctl.send('switch to B', d);

    // 3. 供应商 A 的旧 Promise 延迟 resolve -> 不得回写污染 commandsCache，也不得渲染旧菜单
    resolveSlowA([{name: 'stale-from-a', description: 'a', argumentHint: ''}]);
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(lastMenuOpts, [], '旧请求延迟 resolve 不得渲染已切走的供应商 A 菜单');

    // 4. 在供应商 B 下输入 / -> 必须拿到 B 的命令，不能被 A 污染
    onInput({target: fakeInput});
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(lastMenuOpts, ['from-agy-b'], '切源后命令列表必须为供应商 B 的命令');

    ctl.close();
  } finally {
    HOST.aiProviders = prevProviders;
    globalThis.MutationObserver = origMO;
    if (origRAF && globalThis.window) globalThis.window.requestAnimationFrame = origRAF;
  }
});

await ok('controller.ts：冷启动（conv === null）与切换新对话（conv.ref !== d.ai.thread 且缓存为空）时首次输入 / 立即渲染命令菜单', async () => {
  const prevProviders = HOST.aiProviders;
  const origMO = globalThis.MutationObserver;
  const origRAF = globalThis.window?.requestAnimationFrame;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.window = {
    setTimeout: (f, ms) => setTimeout(f, ms).unref(),
    clearTimeout: id => clearTimeout(id),
    requestAnimationFrame: () => 0,
  };
  HOST.aiProviders = () => ({antigravity: ['Antigravity', ['默认']]});
  function mountController(commandBatches) {
    const listeners = new Map();
    let lastMenuOpts = [], sessionIdx = 0;
    class MiniEl {
      constructor(tag = 'div') { this.tagName = tag; this.attrs = new Map(); this.children = []; this.ownerDocument = miniDoc; this.nodeType = 1; }
      setAttribute(k, v) { this.attrs.set(k, String(v)); }
      getAttribute(k) { return this.attrs.get(k) ?? null; }
      get lastChild() { return this.children.at(-1) ?? null; }
      append(...cs) { for (const c of cs) { if (c?.nodeType === 11) this.children.push(...c.children); else this.children.push(c); } }
      appendChild(c) { this.append(c); return c; }
      remove() {}
      getClientRects() { return []; }
    }
    const miniDoc = {
      createElement: t => new MiniEl(t),
      createElementNS: (_, t) => new MiniEl(t),
      createTextNode: s => ({nodeType: 3, data: s, appendData(x) { this.data += x; }}),
      createDocumentFragment: () => Object.assign(new MiniEl('#frag'), {nodeType: 11}),
    };
    const handoffForm = Object.assign(new MiniEl('form'), {
      append(...nodes) {
        lastMenuOpts = [];
        const walk = el => {
          if (!el) return;
          if (el.attrs?.has('data-command')) lastMenuOpts.push(el.attrs.get('data-command'));
          for (const c of el.children || []) walk(c);
        };
        for (const nd of nodes) walk(nd);
      },
    });
    const root = {ownerDocument: miniDoc, querySelector: sel => sel === '#handoff-form' ? handoffForm : null};
    const d = {ai: {thread: [], model: 'Antigravity · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: true}}};
    const view = {root, lower: {data: d}, frame: {feedback() {}}, frames() {}, registerDomEvent(_el, ev, fn) { listeners.set(ev, fn); }};
    const plugin = {
      settings: {ai: {enabled: true, provider: 'antigravity', effort: 'high', permission: 'confirm', archiveDays: 30, saveFolder: '收件箱/'}},
      index: {config: {ai: {askRead: ['日记/'], noWrite: ['潮线/配置.md'], autoWrite: []}}, source: {files: () => []}},
      vaultRoot: () => 'X:\\Vault',
      localStore: {load: () => [], save() {}},
      aiApiKey: () => '',
      aiModels: () => null,
      aiProviderInfo: id => resolveProvider(id),
    };
    const provider = {
      caps: {rewind: false},
      create() {
        const list = commandBatches[sessionIdx++] || [];
        return {
          allowed: new Set(),
          caps: {rewind: false},
          send: () => 'u1',
          setModel: async () => {},
          setEffort: async () => {},
          setMode() {},
          models: async () => [],
          commands: async () => list,
          mcp: async () => [],
          rewindFiles: async () => ({canRewind: false, filesChanged: [], error: ''}),
          interrupt: async () => {},
          close() {},
        };
      },
    };
    const ctl = createAIController({view, plugin, provider});
    return {ctl, d, onInput: listeners.get('input'), getMenu: () => lastMenuOpts, clearMenu: () => { lastMenuOpts = []; }};
  }
  try {
    // 用例 A：冷启动（conv === null），commands() 首次即返回非空列表 -> 第一次输入 / 必须立即渲染
    const a = mountController([[{name: 'help', description: 'show help', argumentHint: ''}, {name: 'plan', description: 'make plan', argumentHint: ''}]]);
    a.onInput({target: {id: 'handoff-input', value: '/', selectionStart: 1}});
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(a.getMenu(), ['help', 'plan'], '冷启动首次输入 / 必须立即渲染非空命令菜单');
    a.ctl.close();

    // 用例 B：已有对话后切到新对话（conv.ref !== d.ai.thread 且 commandsCache === null）-> 第一次输入 / 必须立即渲染新会话命令菜单
    const b = mountController([
      [{name: 'old-cmd', description: 'old', argumentHint: ''}],
      [{name: 'fresh-cmd', description: 'fresh', argumentHint: ''}],
    ]);
    b.ctl.send('start thread 1', b.d); // 建立 conv1，此时尚未输入 /（commandsCache === null）
    b.d.ai.thread = [];                // 切换到新对话，使 conv.ref !== d.ai.thread
    b.clearMenu();
    b.onInput({target: {id: 'handoff-input', value: '/', selectionStart: 1}});
    await new Promise(r => setTimeout(r, 20));
    assert.deepEqual(b.getMenu(), ['fresh-cmd'], '切换新对话后首次输入 / 必须立即渲染新会话命令菜单');
    b.ctl.close();
  } finally {
    HOST.aiProviders = prevProviders;
    globalThis.MutationObserver = origMO;
    if (origRAF && globalThis.window) globalThis.window.requestAnimationFrame = origRAF;
  }
});

// —— 九、存量 gemini 配置 S1 平滑迁移全分支、畸形容错与提示清除 ——
await ok('S1 迁移 ①：单开 gemini → 回退 claude、绝不偷开任何预设、删孤儿键、置一次性提示、零触碰 secretStorage', () => {
  assert.equal(typeof acp.migrateAISettings, 'function', 'acp.ts 须导出纯函数 migrateAISettings');
  const secretCalls = [];
  const secretStorage = {
    getSecret(k) { secretCalls.push(['get', k]); return 'kept-key'; },
    setSecret(k, v) { secretCalls.push(['set', k, v]); },
    deleteSecret(k) { secretCalls.push(['del', k]); },
  };
  const stored = {
    enabled: true,
    provider: 'gemini',
    providers: {
      claude: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
      codex: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
      gemini: {on: true, command: 'gemini', args: '--experimental-acp', apiKeySecret: 'shared-google-key', name: ''},
      antigravity: {on: false, command: '', args: '', apiKeySecret: 'shared-google-key', name: ''},
      codebuddy: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
      deepseek: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
      custom: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
    },
    extraKeep: 'preserve-me',
  };
  const res = acp.migrateAISettings(stored);
  assert.equal(res.changed, true);
  assert.equal(res.hadGemini, true);
  assert.equal(res.geminiOn, true);
  assert.equal(res.noticeSet, true);
  assert.equal(res.ai.provider, 'claude');
  assert.equal('gemini' in res.ai.providers, false, '孤儿键 providers.gemini 须删除');
  for (const id of PROVIDERS) assert.equal(res.ai.providers[id].on, false, `不得偷开 ${id}`);
  assert.equal(res.ai.providers.antigravity.apiKeySecret, 'shared-google-key', '保留 antigravity 密钥引用');
  assert.equal(res.ai.geminiRemovedNotice, true, '单开 gemini 且其余全关时须置一次性提示标记');
  assert.equal(res.ai.extraKeep, 'preserve-me', '无关字段保持原样');
  assert.deepEqual(secretCalls, [], '迁移过程绝不触碰 secretStorage');
  void secretStorage;
});

await ok('S1 迁移 ②：antigravity + gemini 双开且默认 gemini → 优先回退 antigravity、不偷开其他、不置空供应商提示', () => {
  assert.equal(typeof acp.migrateAISettings, 'function');
  const stored = {
    enabled: true,
    provider: 'gemini',
    providers: {
      claude: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
      gemini: {on: true, command: '', args: '', apiKeySecret: 'k-gem', name: ''},
      antigravity: {on: true, command: 'agy', args: 'acp', apiKeySecret: 'k-gem', name: ''},
    },
  };
  const res = acp.migrateAISettings(stored);
  assert.equal(res.changed, true);
  assert.equal(res.ai.provider, 'antigravity');
  assert.equal('gemini' in res.ai.providers, false);
  assert.equal(res.ai.providers.antigravity.on, true);
  assert.equal(res.ai.providers.claude.on, false, '不得偷开 claude');
  assert.equal(res.ai.geminiRemovedNotice, undefined, '仍有已开启供应商时不置空供应商提示');
  assert.equal(res.noticeSet, false);
});

await ok('S1 迁移 ③：其余预设已开 + gemini 关（仅清孤儿键）；全关 + provider=gemini（回退 claude 且不置提示）', () => {
  assert.equal(typeof acp.migrateAISettings, 'function');
  const r1 = acp.migrateAISettings({
    enabled: true,
    provider: 'claude',
    providers: {
      claude: {on: true, command: '', args: '', apiKeySecret: '', name: ''},
      gemini: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
    },
  });
  assert.equal(r1.changed, true);
  assert.equal(r1.ai.provider, 'claude');
  assert.equal('gemini' in r1.ai.providers, false);
  assert.equal(r1.ai.geminiRemovedNotice, undefined);

  const r2 = acp.migrateAISettings({
    enabled: true,
    provider: 'gemini',
    providers: {
      claude: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
      gemini: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
    },
  });
  assert.equal(r2.changed, true);
  assert.equal(r2.ai.provider, 'claude');
  assert.equal(r2.ai.providers.claude.on, false);
  assert.equal('gemini' in r2.ai.providers, false);
  assert.equal(r2.ai.geminiRemovedNotice, undefined);

  // 已迁移干净的再次执行为幂等无变更
  const r3 = acp.migrateAISettings(r1.ai);
  assert.equal(r3.changed, false);
});

await ok('S1 迁移 ④：畸形 localStorage（ai: null / providers: null / providers.gemini: "bad" / 原型键）安全容错不崩不污染', () => {
  assert.equal(typeof acp.migrateAISettings, 'function');
  for (const bad of [
    null,
    'bad-string',
    123,
    [],
    {provider: 'gemini', providers: null},
    {provider: 'gemini', providers: 'bad'},
    {provider: 'toString', providers: {gemini: 'bad', claude: 'corrupt'}},
    {provider: 'gemini', providers: {gemini: {on: 'yes'}, claude: null}},
  ]) {
    const res = acp.migrateAISettings(bad);
    assert.ok(PROVIDERS.includes(res.ai.provider), `畸形输入 ${JSON.stringify(bad)} 回退后 provider 须合法`);
    assert.equal('gemini' in res.ai.providers, false);
    assert.equal('0' in res.ai, false, '不得把字符串拆成索引污染 ai');
    assert.equal('0' in res.ai.providers.claude, false, '不得把字符串拆成索引污染 providers.claude');
    for (const id of PROVIDERS) assert.equal(typeof res.ai.providers[id].on, 'boolean');
  }
});

await ok('S1 迁移 ⑤：提示标记关闭与开启任一预设自动清除', () => {
  assert.equal(typeof acp.dismissGeminiRemovedNotice, 'function', 'acp.ts 须导出 dismissGeminiRemovedNotice');
  const single = acp.migrateAISettings({
    enabled: true,
    provider: 'gemini',
    providers: {claude: {on: false}, gemini: {on: true}},
  });
  assert.equal(single.ai.geminiRemovedNotice, true);
  assert.equal(acp.dismissGeminiRemovedNotice(single.ai), true);
  assert.equal(single.ai.geminiRemovedNotice, undefined);
  assert.equal(acp.dismissGeminiRemovedNotice(single.ai), false);

  // 若用户开启了任意预设后再次迁移校验，自动清除遗留提示标记
  const withNotice = {...single.ai, geminiRemovedNotice: true, providers: {...single.ai.providers, antigravity: {...single.ai.providers.antigravity, on: true}}};
  const cleared = acp.migrateAISettings(withNotice);
  assert.equal(cleared.ai.geminiRemovedNotice, undefined);
  assert.equal(cleared.changed, true);
});

// —— 十、历史对话打开/续聊回归：移除供应商旧 sessionId 零跨家复用、新开 session/new、插一次提示与边界容错 ——
await ok('controller.ts：打开并续聊 providerId=gemini 旧会话 → 零跨家 session/load|resume、清零 sessionId 并落盘、用当前供应商 session/new 且不重复插提示', async () => {
  const prevProviders = HOST.aiProviders;
  const origMO = globalThis.MutationObserver;
  const origRAF = globalThis.window?.requestAnimationFrame;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.window = {
    setTimeout: (f, ms) => setTimeout(f, ms).unref(),
    clearTimeout: id => clearTimeout(id),
    requestAnimationFrame: () => 0,
  };
  const listeners = new Map();
  class MiniEl {
    constructor(tag = 'div') { this.tagName = tag; this.attrs = new Map(); this.children = []; this.ownerDocument = miniDoc; this.nodeType = 1; }
    setAttribute(k, v) { this.attrs.set(k, String(v)); }
    getAttribute(k) { return this.attrs.get(k) ?? null; }
    get lastChild() { return this.children.at(-1) ?? null; }
    append(...cs) { for (const c of cs) { if (c?.nodeType === 11) this.children.push(...c.children); else this.children.push(c); } }
    appendChild(c) { this.append(c); return c; }
    remove() {}
    getClientRects() { return []; }
    closest() { return null; }
  }
  const miniDoc = {
    createElement: t => new MiniEl(t),
    createElementNS: (_, t) => new MiniEl(t),
    createTextNode: s => ({nodeType: 3, data: s, appendData(x) { this.data += x; }}),
    createDocumentFragment: () => Object.assign(new MiniEl('#frag'), {nodeType: 11}),
  };
  const root = {ownerDocument: miniDoc, querySelector: () => null};
  let storedConvs = [{
    id: 'conv-gem-1',
    title: '旧的 Gemini 对话',
    created: 1700000000000,
    updated: 1700000001000,
    sessionId: 'old-gemini-sid',
    resumeAt: null,
    model: 'Gemini CLI · 默认',
    label: 'Gemini CLI · 默认',
    providerId: 'gemini',
    effort: 'high',
    mode: 'confirm',
    mentions: [],
    items: [{role: 'user', text: '旧问题'}, {role: 'ai', model: 'Gemini CLI · 默认', text: '旧回答', tools: [], meta: '', cont: false}],
  }];
  const d = {ai: {thread: [], model: 'Antigravity · 默认', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: true}}};
  const view = {
    root,
    lower: {data: d, ai: {render() {}}},
    frame: {feedback() {}},
    frames() {},
    registerDomEvent(_el, ev, fn) { listeners.set(ev, fn); },
  };
  const plugin = {
    settings: {
      ai: {
        enabled: true,
        provider: 'antigravity',
        providers: {
          claude: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
          codex: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
          antigravity: {on: true, command: '', args: '', apiKeySecret: '', name: ''},
          codebuddy: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
          deepseek: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
          custom: {on: false, command: '', args: '', apiKeySecret: '', name: ''},
        },
        effort: 'high',
        permission: 'confirm',
        archiveDays: 30,
        saveFolder: '收件箱/',
      },
    },
    index: {config: {ai: {askRead: ['日记/'], noWrite: ['潮线/配置.md'], autoWrite: []}}, source: {files: () => []}},
    vaultRoot: () => 'X:\\Vault',
    localStore: {
      load: () => structuredClone(storedConvs),
      save: (_k, v) => { storedConvs = structuredClone(v); },
    },
    aiApiKey: () => '',
    aiModels: () => null,
    aiProviderInfo: id => resolveProvider(id),
  };

  // 使用真实 createAcpSession + 假子进程验证底层 RPC 零 session/load、零 session/resume、改走 session/new
  const rpcMethods = [];
  const createCalls = [];
  await withPlatformAsync('win32', {LOCALAPPDATA: 'X:\\Local'}, async () => {
    makeFakeEnv({
      onClientRpc(m, reply) {
        rpcMethods.push({method: m.method, params: m.params});
        if (m.method === 'initialize') {
          reply({jsonrpc: '2.0', id: m.id, result: {protocolVersion: 1, agentInfo: {name: 'Antigravity', version: '1.6.1'}, agentCapabilities: {loadSession: true, sessionCapabilities: {resume: {}}}}});
        } else if (m.method === 'session/new') {
          reply({jsonrpc: '2.0', id: m.id, result: {sessionId: 'new-agy-sid'}});
        } else if (m.method === 'session/prompt') {
          reply({jsonrpc: '2.0', id: m.id, result: {stopReason: 'end_turn'}});
        }
      },
    });
    // 同时保留 controller 所需的定时器/RAF
    globalThis.window.clearTimeout = id => clearTimeout(id);
    globalThis.window.requestAnimationFrame = () => 0;

    const provider = {
      caps: {rewind: false},
      create(opts) {
        createCalls.push({providerId: opts.providerId, resume: opts.resume});
        return createAcpSession({
          ...opts,
          provider: resolveProvider(opts.providerId, plugin.settings.ai.providers),
          files: {read: async () => null, write: async () => null},
        });
      },
    };
    HOST.aiProviders = () => ({antigravity: ['Antigravity', ['默认']]});
    try {
      const ctl = createAIController({view, plugin, provider});
      const onClick = listeners.get('click');
      // 模拟点开历史对话 conv-gem-1
      const fakeOpenBtn = {dataset: {ai: 'open', id: 'conv-gem-1'}, closest(sel) { return sel.includes('[data-ai]') ? fakeOpenBtn : null; }};
      onClick({target: fakeOpenBtn});

      // 打开后持久化记录的 sessionId 已同步清零、providerId 与 label 已刷新、且插入一条清晰 note
      const afterOpen = storedConvs.find(c => c.id === 'conv-gem-1');
      assert.ok(afterOpen);
      assert.equal(afterOpen.sessionId, null, '打开旧 gemini 对话后持久化 sessionId 须同步清零');
      assert.equal(afterOpen.providerId, 'antigravity', 'providerId 须刷新为当前可用供应商');
      assert.equal(afterOpen.label, 'Antigravity · 默认', 'label 须刷新为当前供应商标签');
      const notesAfterOpen = afterOpen.items.filter(x => x.role === 'note');
      assert.equal(notesAfterOpen.length, 1, '须插入 1 条移除提示 note');
      assert.match(notesAfterOpen[0].text, /Antigravity/);

      // 续聊第 1 轮：绝不调用 session/load 或 session/resume，且改走 session/new
      ctl.send('续聊第一句', d);
      await new Promise(r => setTimeout(r, 80));
      assert.equal(createCalls.length, 1);
      assert.equal(createCalls[0].providerId, 'antigravity');
      assert.equal(createCalls[0].resume, undefined, '严禁把旧 gemini sessionId 传给 resume');
      assert.equal(rpcMethods.some(r => r.method === 'session/load' || r.method === 'session/resume'), false, '底层 RPC 不得发 session/load 或 session/resume');
      assert.equal(rpcMethods.filter(r => r.method === 'session/new').length, 1, '须走 session/new 开启新会话');

      // 续聊第 2 轮：不重复插入移除提示
      ctl.send('续聊第二句', d);
      await new Promise(r => setTimeout(r, 80));
      ctl.close();
      const afterTurn2 = storedConvs.find(c => c.id === 'conv-gem-1');
      const notesAfterTurn2 = afterTurn2.items.filter(x => x.role === 'note');
      assert.equal(notesAfterTurn2.length, 1, '续聊第二轮不得重复插入提示');
      assert.equal(afterTurn2.sessionId, 'new-agy-sid');
    } finally {
      HOST.aiProviders = prevProviders;
      globalThis.MutationObserver = origMO;
      if (origRAF && globalThis.window) globalThis.window.requestAnimationFrame = origRAF;
    }
  });
});

await ok('controller.ts：无已开启供应商时打开/续聊旧 gemini 对话不崩溃、零启动进程且清零旧 sessionId；畸形会话存储容错', async () => {
  const prevProviders = HOST.aiProviders;
  const origMO = globalThis.MutationObserver;
  const origRAF = globalThis.window?.requestAnimationFrame;
  globalThis.MutationObserver = class { observe() {} disconnect() {} };
  globalThis.window = {
    setTimeout: (f, ms) => setTimeout(f, ms).unref(),
    clearTimeout: id => clearTimeout(id),
    requestAnimationFrame: () => 0,
  };
  const listeners = new Map();
  const root = {ownerDocument: {}, querySelector: () => null};
  let storedConvs = [{
    id: 'conv-gem-empty',
    title: '无可用供应商时的旧对话',
    created: 1700000000000,
    updated: 1700000001000,
    sessionId: 'stale-gem-sid-2',
    resumeAt: null,
    model: 'Gemini CLI · 默认',
    label: 'Gemini CLI · 默认',
    providerId: 'gemini',
    effort: 'high',
    mode: 'confirm',
    mentions: [],
    items: [{role: 'user', text: '旧问题'}],
  }];
  const d = {ai: {thread: [], model: '', agent: '', draft: ''}, ui: {}, settingsR27: {ai: {enabled: false}}};
  const view = {root, lower: {data: d, ai: {render() {}}}, frame: {feedback() {}}, frames() {}, registerDomEvent(_el, ev, fn) { listeners.set(ev, fn); }};
  const plugin = {
    settings: {
      ai: {
        enabled: true,
        provider: 'claude',
        providers: Object.fromEntries(PROVIDERS.map(id => [id, {on: false, command: '', args: '', apiKeySecret: '', name: ''}])),
        effort: 'high',
        permission: 'confirm',
        archiveDays: 30,
        saveFolder: '收件箱/',
      },
    },
    index: {config: {ai: {askRead: ['日记/'], noWrite: ['潮线/配置.md'], autoWrite: []}}, source: {files: () => []}},
    vaultRoot: () => 'X:\\Vault',
    localStore: {
      load: () => storedConvs,
      save: (_k, v) => { storedConvs = structuredClone(v); },
    },
    aiApiKey: () => '',
    aiModels: () => null,
    aiProviderInfo: id => resolveProvider(id),
  };
  let spawnCount = 0;
  const provider = {caps: {rewind: false}, create() { spawnCount++; throw new Error('无可用供应商时不应创建会话'); }};
  HOST.aiProviders = () => ({claude: ['Claude Agent', ['默认']]});
  try {
    const ctl = createAIController({view, plugin, provider});
    const onClick = listeners.get('click');
    const fakeOpenBtn = {dataset: {ai: 'open', id: 'conv-gem-empty'}, closest(sel) { return sel.includes('[data-ai]') ? fakeOpenBtn : null; }};
    onClick({target: fakeOpenBtn});
    assert.equal(storedConvs[0].sessionId, null, '无可用供应商时也须清零旧 sessionId');
    assert.equal(storedConvs[0].items.filter(x => x.role === 'note').length, 1);
    // 尝试发送不崩溃、不启动任何供应商
    ctl.send('再发一句', d);
    assert.equal(spawnCount, 0, '无可用供应商时零启动');
    // 畸形存储（非数组）也不崩溃
    storedConvs = 'corrupted-not-array';
    onClick({target: fakeOpenBtn});
    ctl.close();
  } finally {
    HOST.aiProviders = prevProviders;
    globalThis.MutationObserver = origMO;
    if (origRAF && globalThis.window) globalThis.window.requestAnimationFrame = origRAF;
  }
});

// 还原全局
Object.defineProperty(process, 'platform', origPlatform);
for (const k of Object.keys(process.env)) delete process.env[k];
Object.assign(process.env, origEnv);
globalThis.window = origWindow;

console.log(bad ? `✗ 失败 ${bad} / ${n} 项` : `✓ Antigravity ACP 与移除 Gemini CLI 回归：${n} 项全部通过`);
process.exitCode = bad ? 1 : 0;
