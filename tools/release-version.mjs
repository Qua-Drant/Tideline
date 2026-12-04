// 一键升版本号：npm run bump -- <x.y.z | patch | minor | major> [--dry-run]
//   1. 工作区必须干净（npm version 也会拒绝）；
//   2. src/changes.ts 最前一项必须已是新版本（升级纸条读它；先写好变化并提交，再升版本号）；
//   3. npm version <新版本>：改 package.json、package-lock.json，钩子 tools/version-bump.mjs 同步 manifest.json、versions.json 并 git add，
//      然后提交、打 tag。.npmrc 的 tag-version-prefix="" 让 tag 不带 v（Obsidian 要求 tag 与 manifest.json 的 version 完全相同）；
//   4. node tools/check-release-tag.mjs <新版本> 再核对一遍；
//   5. 不推送：提示用 git push --follow-tags 推上去，之后 release.yml 建草稿 release。
// --dry-run 只做第 1、2 步并说明会升到哪个版本，什么都不改。
import {spawnSync, execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2), dry = args.includes('--dry-run'), want = args.find(a => a !== '--dry-run');
const fail = msg => { console.error(`✗ ${msg}`); process.exit(1); };
if (!want) fail('用法：npm run bump -- <x.y.z | patch | minor | major> [--dry-run]');
if (/^v/i.test(want)) fail(`版本号不带 v：写 ${want.slice(1)}`);

const current = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8')).version;
const m = /^(\d+)\.(\d+)\.(\d+)$/.exec(current);
if (!m) fail(`package.json 的 version 不是 x.y.z：${current}`);
const [maj, min, pat] = m.slice(1).map(Number);
const next = want === 'major' ? `${maj + 1}.0.0` : want === 'minor' ? `${maj}.${min + 1}.0` : want === 'patch' ? `${maj}.${min}.${pat + 1}` : want;
if (!/^\d+\.\d+\.\d+$/.test(next)) fail(`版本号要写成 x.y.z，或 patch / minor / major：${want}`);
if (next === current) fail(`已经是 ${current}`);

const dirty = execFileSync('git', ['status', '--porcelain'], {cwd: root, encoding: 'utf8'}).trim();
if (dirty) fail(`工作区有未提交的改动，先提交或收起：\n${dirty}`);
const first = /\[\s*'(\d+\.\d+\.\d+)'/.exec(fs.readFileSync(path.join(root, 'src/changes.ts'), 'utf8'))?.[1];
if (first !== next) fail(`src/changes.ts 最前一项是 ${first ?? '（没有）'}，先在最前加 ['${next}', [...]] 写这一版的变化并提交`);

if (dry) { console.log(`✓ 可以升级：${current} → ${next}（--dry-run，没有改动）`); process.exit(0); }
// npm run 里 npm_execpath 指向 npm 自己（npm-cli.js）；直接用 node 跑时退回 shell 里的 npm
const npm = process.env.npm_execpath;
const r = npm && /\.[cm]?js$/.test(npm) ? spawnSync(process.execPath, [npm, 'version', next], {cwd: root, stdio: 'inherit'})
  : spawnSync('npm', ['version', next], {cwd: root, stdio: 'inherit', shell: true});
if (r.status !== 0) fail('npm version 失败（见上面的输出）');
const c = spawnSync(process.execPath, [path.join(root, 'tools/check-release-tag.mjs'), next], {cwd: root, stdio: 'inherit'});
if (c.status !== 0) fail('版本号核对没过（见上面的输出）');
console.log(`\n✓ ${current} → ${next}：已提交并打 tag ${next}。确认无误后推送：git push --follow-tags`);
