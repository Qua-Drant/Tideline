# 第三方组件与许可 · Third-party notices

Tideline 的发布文件（`main.js`、`styles.css`）里包含以下第三方作品。许可原文在 [licenses/](licenses/) 文件夹，构建也把相应许可附入独立的 JS 和 CSS 发布文件。

| 组件 | 用在哪里 | 许可 | 原文 |
| --- | --- | --- | --- |
| [perfect-freehand](https://github.com/steveruizok/perfect-freehand) 1.2.2，© 2021 Stephen Ruiz Ltd | 所有手绘笔压线条（打包进 `main.js`） | MIT | [licenses/perfect-freehand.txt](licenses/perfect-freehand.txt) |
| [marked](https://github.com/markedjs/marked) 17.0.5，© 2018–2026 MarkedJS，© 2011–2018 Christopher Jeffrey | 指引页渲染 AI 回复的 Markdown（`src/draw/proto/vendor/marked.mjs`，打包进 `main.js`） | MIT | [licenses/marked.txt](licenses/marked.txt) |
| [IBM Plex Mono](https://github.com/IBM/plex) Light，© 2017 IBM Corp.，保留字体名 “Plex” | 时刻与数字的等宽字（内嵌在 `styles.css`） | SIL Open Font License 1.1 | [licenses/IBM-Plex-Mono.txt](licenses/IBM-Plex-Mono.txt) |
| [Noto Sans SC](https://github.com/notofonts/noto-cjk)（思源黑体）Light | 手写字：界面里少量汉字的笔画骨架由这款字体的字形细化得到，再用自绘笔压线重描（`src/draw/proto/paper-handfont-r28.js`）。不包含字体文件本身 | SIL Open Font License 1.1 | [licenses/Noto-Sans-CJK.txt](licenses/Noto-Sans-CJK.txt) |

插件界面里的插画（货舱、灯塔、海图、船、天空等）由作者绘制或用本地 perfect-freehand 生成，属于本项目。

构建用的 [esbuild](https://github.com/evanw/esbuild)（MIT）只在开发时使用，不进入发布文件。

## MCP 子包 · MCP subpackage

可选的独立 MCP Server（[mcp/](mcp/)）不进入插件发行包。它的构建产物 `mcp/dist/tideline-mcp.mjs` 是单文件，打包进了以下运行时第三方依赖（按 esbuild 的 metafile 统计，版本以 [mcp/package-lock.json](mcp/package-lock.json) 为准）。构建时把潮线自己的许可（MITNC-1.0，[mcp/LICENSE](mcp/LICENSE)）和下面每个包的许可原文写在产物开头；某个打包进去的包缺许可字段或许可文件时构建会报错停下。

| 组件 | 用在哪里 | 许可 |
| --- | --- | --- |
| [@modelcontextprotocol/sdk](https://github.com/modelcontextprotocol/typescript-sdk) 1.32.3，© 2024 Anthropic, PBC | MCP 协议与 `stdio` 传输 | MIT |
| [ajv](https://github.com/ajv-validator/ajv) 8.20.0，© 2015–2021 Evgeny Poberezkin | JSON Schema 校验（随 MCP SDK 打包） | MIT |
| [ajv-formats](https://github.com/ajv-validator/ajv-formats) 3.0.1，© 2020 Evgeny Poberezkin | JSON Schema 格式校验（随 MCP SDK 打包） | MIT |
| [fast-deep-equal](https://github.com/epoberezkin/fast-deep-equal) 3.1.3，© 2017 Evgeny Poberezkin | 随 ajv 打包 | MIT |
| [fast-uri](https://github.com/fastify/fast-uri) 3.1.9，© 2011–2021 Gary Court，© 2021–present The Fastify team | 随 ajv 打包 | BSD-3-Clause |
| [json-schema-traverse](https://github.com/epoberezkin/json-schema-traverse) 1.0.0，© 2017 Evgeny Poberezkin | 随 ajv 打包 | MIT |
| [yaml](https://github.com/eemeli/yaml) 2.9.1，© Eemeli Aro | 读写笔记属性 | ISC |
| [zod](https://github.com/colinhacks/zod) 4.6.7，© 2025 Colin McDonnell | 工具参数校验 | MIT |
| [zod-to-json-schema](https://github.com/StefanTerdell/zod-to-json-schema) 3.25.2，© 2020 Stefan Terdell | 工具参数转 JSON Schema（随 MCP SDK 打包） | ISC |

MCP 子包的构建同样用 esbuild（MIT），只在开发时使用，不进入产物。
