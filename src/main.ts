// 潮线：Obsidian 插件入口。注册视图、侧边栏按钮和命令；建索引（启动时一次，之后增量）。
import {MarkdownView, parseYaml, Platform, Plugin, TFile} from 'obsidian';
import type {WorkspaceLeaf} from 'obsidian';
import {CompassView, VIEW_TYPE} from './view.ts';
import {normalizeHiddenModules} from './frame.ts';
import {Index} from './data/index.ts';
import {createDrafts} from './data/idea-drafts.ts';
import type {IdeaDrafts} from './data/idea-drafts.ts';
import {createDoubts} from './data/doubts.ts';
import type {Doubts} from './data/doubts.ts';
import {createUnwritten} from './data/unwritten.ts';
import type {UnwrittenStore} from './data/unwritten.ts';
import {obsidianMedia, obsidianSource, obsidianWriter} from './data/source-obsidian.ts';
import {CompassSettingTab, DEFAULT_AI, DEFAULT_DEVICE} from './settings.ts';
import {PROVIDERS, resolveProvider, probe, createAcpSession, migrateAISettings, copySafe} from './ai/acp.ts';
import {zoteroInfo} from './data/zotero.ts';
import {createCalendars} from './data/calendar.ts';
import type {Clock} from './data/types.ts';
import type {AIProviderFactory, ModelOption, ProbeResult} from './ai/types.ts';
import type {CompassLeaf, CompassViewLike, LocalSettings, PluginSettings} from './plugin-types.ts';

const pad = (n: number) => String(n).padStart(2, '0');
const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const hasOwn = (o: object, k: string) => Object.prototype.hasOwnProperty.call(o, k);

export default class CompassPlugin extends Plugin {
  // 字段都在 onload 里赋值；这里只声明类型（declare：不产生代码）
  /** 启动耗时（毫秒） */
  declare perf: {loadMs: number | null; indexMs: number | null};
  declare settings: PluginSettings;
  /** status：每家一次握手的结果；models：代理报过的模型清单 */
  declare ai: {status: Record<string, ProbeResult>; checked: boolean; models?: Record<string, ModelOption[]>};
  declare aiProvider: AIProviderFactory;
  /** Obsidian 的本机存储（按仓库分开，不写进仓库、不同步） */
  declare localStore: {load(key: string): unknown; save(key: string, value: unknown): void};
  declare local: LocalSettings;
  declare writer: ReturnType<typeof obsidianWriter>;
  /** 找正文里嵌的附件 */
  declare media: ReturnType<typeof obsidianMedia>;
  /** 在 macOS 上：快捷键写成 Cmd */
  declare mac: boolean;
  /** 没保存的想法修改（只在这台设备上） */
  declare drafts: IdeaDrafts;
  /** 还没写成笔记的新条目（只在这台设备上） */
  declare unwritten: UnwrittenStore;
  /** 可能只写了一半、等使用者看一眼的笔记（只在这台设备上） */
  declare doubts: Doubts;
  declare index: Index;
  declare calendars: ReturnType<typeof createCalendars>;
  /** 最近一个获得焦点的 Markdown 标签页 */
  declare noteLeaf?: WorkspaceLeaf | null;
  /** 测试工具可以把日历每次联网的上限改短（毫秒） */
  declare calendarTimeoutMs?: number;
  async onload(){
    const t0 = performance.now();
    this.perf = {loadMs: null, indexMs: null};
    // data.json：{clock}（早先的版本还存了 ai）；settings.ai 在下面换成指向 local.ai 的访问器
    this.settings = Object.assign({clock: null}, await this.loadData() as Partial<PluginSettings> | null) as PluginSettings;
    // AI：0.3 起经 ACP 接各家代理程序（见 src/ai/acp.ts）。status：每家一次握手的结果
    this.ai = {status: {}, checked: false};
    this.aiProvider = {caps: {rewind: false},
      create: o => createAcpSession({...o, provider: resolveProvider(o.providerId, this.settings.ai.providers),
        files: {read: rel => this.readVaultFile(rel), write: (rel, text) => this.writer.exists?.(rel) ? this.writer.body(rel, () => text) : this.writer.create(rel, text)}})};
    // 只存在这台设备上的东西（AI 对话列表）：Obsidian 的本机存储，按仓库分开，不写进仓库、不同步
    this.localStore = {load: k => this.app.loadLocalStorage(k) as unknown, save: (k, v) => this.app.saveLocalStorage(k, v)};
    // 只属于这台设备的设置（设备偏好、AI 助手、装过的示例、是否起航过、上次所在的页）：Obsidian 的本机存储，不进仓库、不同步。
    // 早先放在 data.json 里的 AI 设置搬过来一次
    // stored：上次 saveSettings 存进本机存储的 local（旧版本存的可能缺字段；安全拷贝过滤原型链危险键）
    const rawStored = this.localStore.load('tideline-local');
    const stored = (isRecord(rawStored) ? rawStored : {}) as Partial<LocalSettings>;
    const migrated = migrateAISettings(
      hasOwn(stored, 'ai') ? stored.ai : undefined,
      hasOwn(this.settings, 'ai') ? this.settings.ai : undefined,
      DEFAULT_AI,
    );
    const deviceObj: Record<string, unknown> = {...DEFAULT_DEVICE};
    const deviceDirty = hasOwn(stored, 'device') && copySafe(deviceObj, stored.device);
    const rawHidden = deviceObj.hiddenModules;
    const hiddenModules = normalizeHiddenModules(rawHidden);
    const hiddenDirty = rawHidden !== undefined && (!Array.isArray(rawHidden) || rawHidden.length !== hiddenModules.length || rawHidden.some((v, i) => v !== hiddenModules[i]));
    deviceObj.hiddenModules = hiddenModules;
    const zoteroObj: Record<string, unknown> = {on: true, folder: ''};
    const zoteroDirty = hasOwn(stored, 'zotero') && copySafe(zoteroObj, stored.zotero);
    const localObj: Record<string, unknown> = {};
    const rootDirty = copySafe(localObj, stored);
    Object.assign(localObj, {
      device: deviceObj,
      ai: migrated.ai,
      examples: hasOwn(stored, 'examples') && Array.isArray(stored.examples) ? stored.examples : [],
      onboarded: hasOwn(stored, 'onboarded') ? !!stored.onboarded : false,
      lastPage: hasOwn(stored, 'lastPage') && typeof stored.lastPage === 'string' && stored.lastPage ? stored.lastPage : 'today',
      calendars: hasOwn(stored, 'calendars') && Array.isArray(stored.calendars) ? stored.calendars : [],
      examplesAsked: hasOwn(stored, 'examplesAsked') ? !!stored.examplesAsked : false,
      version: hasOwn(stored, 'version') && typeof stored.version === 'string' ? stored.version : null,
      zotero: zoteroObj,
    });
    this.local = localObj as unknown as LocalSettings;
    // 0.3 起页面之间只保留纸面滑动：旧的“完整”过场按“滑动”处理
    if (this.local.device.motion !== 'off') this.local.device.motion = 'brief';
    if (migrated.changed || rootDirty || deviceDirty || hiddenDirty || zoteroDirty) { try { this.saveLocal(); } catch { /* 本机存储写不进去：不中断启动 */ } }
    // data.json 里旧的 ai 去掉，换成指向 local.ai 的访问器
    delete (this.settings as Partial<PluginSettings>).ai;
    Object.defineProperty(this.settings, 'ai', {get: () => this.local.ai, enumerable: false});
    this.addSettingTab(new CompassSettingTab(this.app, this));
    this.writer = obsidianWriter(this.app);
    this.media = obsidianMedia(this.app);
    this.mac = Platform.isMacOS;
    this.drafts = createDrafts(this.localStore);
    this.unwritten = createUnwritten(this.localStore, this.writer, parseYaml);
    this.doubts = createDoubts(this.localStore, this.writer);
    this.registerEvent(this.app.vault.on('rename', (f, old) => { this.drafts.move(old, f.path); this.unwritten.move(old, f.path); this.doubts.move(old, f.path); }));
    this.registerEvent(this.app.vault.on('delete', f => { this.doubts.tidy(f.path); }));
    this.index = new Index(obsidianSource(this.app, this));
    this.calendars = createCalendars(this);
    this.registerView(VIEW_TYPE, leaf => new CompassView(leaf, this));
    this.addRibbonIcon('waves', '打开潮线', () => this.activate());
    this.addCommand({id: 'open', name: '打开潮线', callback: () => this.activate()});
    // 布局就绪时建一次索引；第一次 metadataCache 'resolved'（所有文件的属性都已缓存）时再建一次，补上启动时还没缓存好的文件。之后只跟着改动增量更新。
    const workspace = this.app.workspace;
    this.registerEvent(workspace.on('active-leaf-change', leaf => {
      if (leaf?.view instanceof MarkdownView) this.noteLeaf = leaf;
    }));
    workspace.onLayoutReady(async () => {
      this.noteLeaf ??= workspace.getActiveViewOfType(MarkdownView)?.leaf;
      this.index.setExamples(this.local.examples);
      await this.syncZotero(false); // Zotero Integration 的导入文件夹也当文献读（其他插件此时都已载入）
      await this.index.build(); this.perf.indexMs = +this.index.stats.built.toFixed(1);
      // 日历订阅：先用缓存展开，再看要不要刷新；之后每 10 分钟看一次（到了间隔才联网）
      void this.calendars.load().then(() => this.calendars.tick()); // 先用本机缓存展开，再看哪些到了刷新间隔（0.7.1：打开时不再一律联网）
      this.registerInterval(window.setInterval(() => { void this.calendars.tick(); }, 600000));
      // 新建笔记：装着示例航程时，第一篇自己的笔记出现后提示一次要不要清除示例（稍等一下再看，装示例时建的那些先记进清单）
      this.registerEvent(this.app.vault.on('create', f => { if (!(f instanceof TFile) || f.extension !== 'md') return; window.setTimeout(() => { for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) (leaf.view as CompassViewLike).noteCreated?.(f.path); }, 1500); }));
      const ref = this.app.metadataCache.on('resolved', async () => { this.app.metadataCache.offref(ref); await this.index.rebuild(); this.perf.indexMs = +this.index.stats.built.toFixed(1); });
      this.registerEvent(ref);
    });
    this.perf.loadMs = +(performance.now() - t0).toFixed(1);
  }
  onunload(){ this.index?.dispose(); }
  saveLocal(){ this.localStore.save('tideline-local', this.local); }
  async saveSettings(){ await this.saveData({clock: this.settings.clock}); this.saveLocal(); }
  // AI：给开着的每一家做一次 ACP 握手（找命令、看名称与版本，不花用量）。
  //   只查一家（使用者点“检查”、打开这一家、改了命令）时再开一个空会话读模型清单；平时打开指引页只握手，程序版本变了才重新读。
  async detectAI(force = false, only: string | null = null, {models = !!only}: {models?: boolean} = {}){
    if (this.ai.checked && !force) return this.ai;
    const A = this.settings.ai, ids = only ? [only] : PROVIDERS.filter(id => A.providers[id]?.on);
    const results = await Promise.all(ids.map(async (id): Promise<[string, ProbeResult]> => [id, await probe(resolveProvider(id, A.providers), {cwd: this.vaultRoot(), apiKey: this.aiApiKey(id), models: models || (v => this.modelsStale(id, v))}).catch((e: Error) => ({ok: false, error: String(e.message || e)}))]));
    for (const [id, r] of results) { this.ai.status[id] = r; if (r.models?.length) await this.rememberModels(id, r.models, r.version); }
    if (!only) this.ai.checked = true; return this.ai;
  }
  // 代理报过的模型清单记在本机设置里（重开 Obsidian 后模型菜单还在）；默认模型不在新清单里时改回“代理默认”
  // version 是报这份清单的程序版本
  async rememberModels(id: string, list: ModelOption[] | null | undefined, version?: string){
    const conf = this.settings.ai.providers[id]; if (!conf || !list?.length) return;
    const plain = list.map(m => ({value: String(m.value), name: String(m.name)}));
    this.ai.models ??= {}; this.ai.models[id] = plain;
    if (JSON.stringify(conf.models) === JSON.stringify(plain) && (!version || conf.modelsFrom === version)) return;
    if (version) conf.modelsFrom = version;
    conf.models = plain; if (conf.model && !plain.some(m => m.value === conf.model)) conf.model = '';
    await this.saveSettings();
  }
  // 记着的模型清单是不是别的版本报的（没读过清单的、它不报版本的都不算）
  modelsStale(id: string, version: string){ const conf = this.settings.ai.providers[id]; return !!version && !!conf?.models?.length && conf.modelsFrom !== version; }
  // 开对话时的握手也算检查过：供应商卡上的状态和版本提醒跟着更新
  aiConnected(id: string, version: string){ const st = this.ai.status[id]; if (!st?.ok || st.version !== version) this.ai.status[id] = {...st, ok: true, error: undefined, name: st?.name || resolveProvider(id).name, version}; }
  aiModels(id: string){ return this.ai.models?.[id] || this.settings.ai.providers?.[id]?.models || null; }
  // Zotero 文献（0.7，见 data/zotero.ts）
  zotero(){ return zoteroInfo(this.app, this.local.zotero?.folder || ''); }
  async syncZotero(rebuild = true){ const z = this.zotero(), on = this.local.zotero?.on !== false && (z.enabled || !!this.local.zotero?.folder);
    if (rebuild) await this.index.setZoteroFolders(on ? z.folders : []); else void this.index.setZoteroFolders(on ? z.folders : []); return z; }
  async importZotero(id?: string | null){ const z = await this.syncZotero(); const cmd = id || z.imports[0]?.id; if (!cmd) return false; try { return this.app.commands.executeCommandById(cmd) !== false; } catch { return false; } }
  aiProviderInfo(id: string){ return resolveProvider(id, this.settings.ai.providers); }
  aiApiKey(id = this.settings.ai.provider){ const key = this.settings.ai.providers?.[id]?.apiKeySecret; try { return key ? this.app.secretStorage?.getSecret(key) || '' : ''; } catch { return ''; } }
  currentNote(){
    const workspace = this.app.workspace;
    const active = workspace.getActiveViewOfType(MarkdownView);
    const leaf = this.noteLeaf;
    const file = active?.file ?? (leaf && workspace.getLeavesOfType('markdown').includes(leaf) ? (leaf.view as MarkdownView).file : null);
    return file?.extension === 'md' ? {path: file.path, title: file.basename} : null;
  }
  vaultRoot(){ return this.app.vault.adapter.basePath || this.app.vault.adapter.getBasePath?.() || ''; }
  async readVaultFile(rel: string){ try { return await this.app.vault.adapter.exists(rel) ? await this.app.vault.adapter.read(rel) : null; } catch { return null; } }
  clearAIConversations(){ try { this.localStore.save('tideline-ai-conversations', []); } catch { /* 本机存储写不进去：照常刷新界面 */ } this.refreshAI(); }
  applyDevice(){ for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) (leaf.view as CompassViewLike).applyDevice?.(); }
  async openCompassSettings(jump?: string){ await this.activate(); (this.app.workspace.getLeavesOfType(VIEW_TYPE) as CompassLeaf[])[0]?.view.openSettings?.(jump); }
  refreshAI(){ for (const leaf of this.app.workspace.getLeavesOfType(VIEW_TYPE)) (leaf.view as CompassViewLike).refreshAI?.(); }
  openSettings(jump?: string){ void this.openCompassSettings(jump); }
  // 时刻：设置里固定了就用固定的（沙盒仓库用它和原型对照），否则用本机时间
  clock(): Clock{
    if (this.settings.clock?.date) return {date: this.settings.clock.date, time: this.settings.clock.time || '12:00'};
    const d = new Date(); return {date: `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`, time: `${pad(d.getHours())}:${pad(d.getMinutes())}`, seconds: pad(d.getSeconds())};
  }
  async activate(){
    const {workspace} = this.app, have = workspace.getLeavesOfType(VIEW_TYPE)[0];
    const leaf = have || workspace.getLeaf('tab');
    if (!have) await leaf.setViewState({type: VIEW_TYPE, active: true});
    void workspace.revealLeaf(leaf);
  }
}
