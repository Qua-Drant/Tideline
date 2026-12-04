// 发版前核对：tag == manifest.json.version == package.json.version，且 versions.json 登记了这个版本。
// tag 必须是 x.y.z，不带 v 前缀：Obsidian 社区插件市场按 manifest.json 的 version 找同名的 GitHub release（.npmrc 的 tag-version-prefix="" 让 npm version 也这样打）。
// .github/workflows/release.yml 用它；本机也可以跑：node tools/check-release-tag.mjs 1.0.0
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = name => JSON.parse(fs.readFileSync(path.join(root, name), 'utf8'));
const tag = process.argv[2] || process.env.GITHUB_REF_NAME || '';
const manifest = read('manifest.json'), pkg = read('package.json'), versions = read('versions.json');
const errors = [];
if (/^v/i.test(tag)) errors.push(`tag “${tag}” 带了 v 前缀：Obsidian 要求 tag 与 manifest.json 的 version 完全相同，改用 ${tag.slice(1)}`);
else if (!/^\d+\.\d+\.\d+$/.test(tag)) errors.push(`tag “${tag}” 不是 x.y.z`);
if (manifest.version !== tag) errors.push(`manifest.json 的 version 是 ${manifest.version}，tag 是 ${tag}`);
if (pkg.version !== tag) errors.push(`package.json 的 version 是 ${pkg.version}，tag 是 ${tag}`);
if (!Object.hasOwn(versions, tag)) errors.push(`versions.json 没有登记 ${tag}`);
if (errors.length) {
  for (const e of errors) console.error(`✗ ${e}`);
  process.exitCode = 1;
} else {
  console.log(`✓ tag ${tag}：manifest.json、package.json、versions.json 一致（minAppVersion ${versions[tag]}）`);
}
