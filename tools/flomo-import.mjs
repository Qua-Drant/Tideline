// 把 flomo 的导出包搬进潮线的想法页。用法见下面的 USAGE；约定见 docs/笔记格式.md“从 flomo 导入的想法”。不联网。
import path from 'node:path';
import {parseArgs} from 'node:util';
import {FlomoError} from './flomo/files.mjs';
import {makeSnapshot, NOTICE, openVault, plan, planUndo, readExport, report, run, saveReport, TEST_MARKER, undo, writeDetails} from './flomo/migrate.mjs';

const USAGE = `用法：npm run flomo -- <命令> [选项]

命令
  report       只看不写（默认）。给出条数、每月条数、标签、附件和可能有问题的笔记；带 --vault 时再和仓库对照，并给出确认码
  test-import  导入到测试库。仓库根目录里必须有“${TEST_MARKER}”文件
  snapshot     把整个仓库复制一份到 --to，作为导入前的快照
  import       正式导入。要带 --confirm（最近一次报告的确认码）和 --snapshot（导入前的快照）
  undo         撤销一批导入：没改过、也没有别的笔记提到的，移到仓库外的隔离目录。不带 --yes 时只列出会做什么

选项
  --export <路径>     flomo 导出的 ZIP，或解压后的文件夹
  --vault <文件夹>    Obsidian 仓库
  --confirm <确认码>  --snapshot <文件夹>  --to <文件夹>  --batch <批次>  --yes
  --expect-count <N>  flomo 页面上显示的总条数；和导出文件对不上就不导入
  --allow-missing     附件缺失的笔记也导入，正文末尾写明“附件缺失”
  --details <文件夹>  另写一份带文件名的明细（含笔记首句），必须在仓库外
  --state <文件夹>    批次记录和隔离目录的位置，默认在用户目录的 .tideline-flomo 里，必须在仓库外。
                      批次记录里有带笔记首句的文件名，隔离目录里是笔记原文，请自己保管
  --config-dir <名字> Obsidian 的配置文件夹，默认 .obsidian`;
const OPTIONS = {export: {type: 'string'}, vault: {type: 'string'}, confirm: {type: 'string'}, snapshot: {type: 'string'}, to: {type: 'string'}, batch: {type: 'string'}, yes: {type: 'boolean'}, 'expect-count': {type: 'string'}, 'allow-missing': {type: 'boolean'}, details: {type: 'string'}, state: {type: 'string'}, 'config-dir': {type: 'string'}, help: {type: 'boolean', short: 'h'}};
const say = (...lines) => { for (const l of lines) console.log(l); };

async function main(argv){
  let args; try { args = parseArgs({args: argv, options: OPTIONS, allowPositionals: true}); } catch (e) { throw new FlomoError(`${e.message}\n\n${USAGE}`); }
  const {values: o, positionals} = args, command = positionals[0] ?? 'report'; if (o.help) { say(USAGE); return; } if (positionals.length > 1 || !['report', 'test-import', 'snapshot', 'import', 'undo'].includes(command)) throw new FlomoError(`不认识的命令\n\n${USAGE}`);
  const need = (...names) => { for (const n of names) if (!o[n]) throw new FlomoError(`${command} 需要 --${n}`); };
  if (command !== 'report') need('vault'); const vault = o.vault ? openVault(o.vault, {configDir: o['config-dir'], state: o.state}) : null, allowMissing = !!o['allow-missing'];
  if (command === 'snapshot') { need('to'); const r = makeSnapshot(vault, o.to); say(`快照做好了，已逐个文件核对：${r.files} 个文件`); return; }
  if (command === 'undo') {
    const list = p => { say(`批次 ${p.batch.id}：移走 ${p.move.length} 条笔记、${p.attachments.length} 个附件；留下 ${p.keep.length} 条笔记、${p.kept} 个附件`); for (const k of p.keep) say(`  留下：${k.time}  ${k.fp.slice(3, 11)}  ${k.why}`); };
    if (!o.yes) { list(planUndo(vault, o.batch)); say('以上只是预览，什么都没动。确认后加 --yes'); return; }
    const r = await undo(vault, {id: o.batch}); list(r); say(`移走的文件在 ${r.box}`, `“读取前先问”名单里的那一项：${r.list}`); return;
  }
  need('export'); const expect = o['expect-count']; if (expect !== undefined && !/^\d{1,7}$/.test(expect)) throw new FlomoError('--expect-count 要填一个数字'); const data = readExport(o.export, vault, {expect: expect === undefined ? undefined : Number(expect)});
  try {
    if (command === 'report') {
      const p = vault ? plan(vault, data, {allowMissing}) : null; say(...report(data, p)); if (o.details) say('', `明细：${writeDetails(vault, o.details, data, p)}`);
      const blocks = p?.blocks ?? data.blocks; if (blocks.length) { say('', '现在还不能导入：', ...blocks.map(b => '  ' + b)); process.exitCode = 1; return; }
      say('', NOTICE); if (p) { saveReport(vault, p); say(`确认码：${p.code}（只对这份导出包、现在的仓库和这次的选项有效）`); } return;
    }
    if (command === 'import') say(NOTICE);
    const r = await run(vault, data, {mode: command === 'import' ? 'formal' : 'test', allowMissing, confirm: o.confirm, snapshot: o.snapshot}), count = k => r.items.filter(x => x.kind === k).length;
    say(r.batch ? `批次 ${r.batch}：写了 ${r.wrote} 条笔记` : '没有要新增的笔记', `已经导入过 ${count('present')}，导入后被删掉 ${count('deleted')}，疑似改过 ${count('edited')}，附件缺失 ${count('missing')}，完全重复 ${count('duplicate')}`, '对账（导出 / 仓库）：', ...r.check.map(c => `  ${c.ok ? '✓' : '✗'} ${c.name}：${c.want} / ${c.got}`));
    if (r.check.every(c => c.ok)) say('导入成功，对账全部一致'); else { say('对账不一致，这次导入不算成功。可以重新运行，或用 undo 撤销'); process.exitCode = 1; }
  } finally { data.source.close(); }
}
try { await main(process.argv.slice(2)); }
catch (e) { // 预料之外的错误只说类型和位置：系统的报错里会带文件名（含笔记首句）
  if (e instanceof FlomoError) console.error(e.message); else { const at = /([\w-]+\.(?:mjs|ts):\d+)/.exec(String(e.stack).split('\n').slice(1).join('\n'))?.[1]; console.error(`出错了，没有做完：${e.code ?? e.name}${at ? `（${path.basename(at)}）` : ''}。重新运行会接着做；已经写好的不会重复写`); }
  process.exitCode = 1;
}
