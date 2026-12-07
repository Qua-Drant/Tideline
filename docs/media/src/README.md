# README 媒体源文件与生成脚本

本目录存放 `README.md` / `README.en.md` 新增视觉资产的可复现生成脚本：

| 生成脚本 | 产物 | 说明 |
|---|---|---|
| `make-banner-light.py` | `docs/media/banner-light.png` | 从原始夜航横幅 `docs/media/banner.png` 重建局部背景场并做精确 Alpha 解混，按 `src/styles/prototype.css` 纸本（light）主题真实 CSS 变量（`--paper: #F4F5F2`、`--ink: #1C2A35`、`--secondary: #5B6871`、`--now: #C8206A`）无毛边合成纸本浅色横幅。 |
| `make-divider-horizon.mjs` | `docs/media/divider-horizon.svg` | 复用 `src/draw/ink.ts` 同款 Catmull-Rom 插值与 `perfect-freehand` 笔压参数，生成深浅双底均清晰可见的静态手绘海平线与小帆船分隔线（无动画、无外部样式依赖）。 |

## 重新生成命令（在仓库根目录）

```bash
python docs/media/src/make-banner-light.py
node docs/media/src/make-divider-horizon.mjs
```
