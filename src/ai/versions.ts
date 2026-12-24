// 接入程序的版本：连上后它报的版本，和这一版潮线实际测过的（acp.ts 的 PRESETS 里的 tested）比一比。
// 只提醒，不联网、不安装、不更新；换不换由使用者决定。纯函数，设置页和指引页共用。
import type {ProviderConf, ProviderPreset, ResolvedProvider} from './types.ts';

/** 界面上怎么说 tested 里的版本：完整测过的是“测过”，只试过连接和切换模式的是“试连过” */
export const triedWord = (p: Pick<ProviderPreset, 'connectOnly'>): string => p.connectOnly ? '试连过' : '测过';

// 1.2.3、v1.2.3-rc.1；认不出的返回 null
function parse(v: string): {core: number[]; pre: string[]} | null{
  const m = /^v?(\d+(?:\.\d+)+)(?:-([\da-z.-]+))?(?:\+[\da-z.-]+)?$/i.exec(v.trim());
  return m ? {core: m[1].split('.').map(Number), pre: m[2] ? m[2].split('.') : []} : null;
}
/** 负数是 a 比 b 旧，0 是一样；有一个认不出就是 null。预发布的（-rc.1）比同号的正式版旧 */
export function compareVersions(a: string, b: string): number | null{
  const x = parse(a), y = parse(b); if (!x || !y) return null;
  for (let i = 0; i < Math.max(x.core.length, y.core.length); i++) { const d = (x.core[i] ?? 0) - (y.core[i] ?? 0); if (d) return d; }
  if (!x.pre.length || !y.pre.length) return y.pre.length - x.pre.length;
  for (let i = 0; i < Math.max(x.pre.length, y.pre.length); i++) {
    const p = x.pre[i], q = y.pre[i]; if (p === q) continue; if (p === undefined) return -1; if (q === undefined) return 1;
    const m = /^\d+$/.test(p), n = /^\d+$/.test(q); return m && n ? Number(p) - Number(q) : m !== n ? (m ? -1 : 1) : p < q ? -1 : 1;
  }
  return 0;
}

/** 要不要提醒：older 是有测过的新版，newer 是这一版还没测过。key 记进设置的 versionSeen，同一版本不再提 */
export interface VersionNotice { kind: 'older' | 'newer'; key: string; text: string; command: string }
/** version 是它报的版本。没测过的家、没报版本的、认不出的、一样的、已经知道了的，都是 null */
export function versionNotice(p: ResolvedProvider, name: string, version: string | undefined, conf: Partial<ProviderConf> = {}): VersionNotice | null{
  const tested = p.tested?.at(-1), d = tested && version ? compareVersions(version, tested) : 0; if (!tested || !version || !d) return null;
  const tried = triedWord(p), kind = d < 0 ? 'older' : 'newer', key = `${kind}:${d < 0 ? tested : version}`; if (Array.isArray(conf.versionSeen) && conf.versionSeen.includes(key)) return null;
  if (kind === 'newer') return {kind, key, text: `潮线还没${tried} ${name} 的这一版（${version}），${tried}的是 ${tested}。`, command: ''};
  const how = (typeof conf.command === 'string' && conf.command.trim() ? '启动命令是你自己填的，请按原来的安装办法更新；用 npm 或官方脚本装的，' : '要更新的话，') + `先退出 Obsidian，再在终端里运行${p.latestOnly ? '（这条命令装的总是最新版，不能指定版本）' : ''}：`;
  return {kind, key, text: `${name} 有潮线${tried}的新版 ${tested}，现在用的是 ${version}。${how}`, command: p.install};
}
