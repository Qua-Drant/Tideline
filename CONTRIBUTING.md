# 参与潮线

欢迎来改潮线。门槛很低：不用签 CLA，不用写长篇设计文档，也可以用 AI 帮你写代码。

## 反馈

- **Bug**：点 New issue 选「Bug 反馈」。贴截图或日志前，先删掉笔记内容、本机路径和密钥。
- **功能建议**：选「功能建议」，说清想做到什么就行。
- **使用提问**：到 Discussions 的 Q&A。
- **安全问题**：见 [SECURITY.md](SECURITY.md)，不要开公开 Issue。

## 提 PR

1. 从最新的 main 拉分支，一个 PR 只做一件事。
2. 本地跑通：

   ```bash
   npm ci
   npm run check   # 类型检查、lint、测试、构建
   ```

3. 按 PR 模板写改了什么、怎么自测。
4. CI 通过后由维护者审阅，统一 squash 合并。

## 合并底线

这四条守住了，PR 才会合并：

1. **新功能先开 issue 讨论**，说好了再动手；修 bug、改文档可以直接提。
2. **用本人 GitHub 账号提交**。
3. **AI 写的代码，自己看懂并实测过**，能讲清每处改动为什么这样写。
4. **遵守 [AGENTS.md](AGENTS.md)、[docs/ARCHITECTURE.md](docs/ARCHITECTURE.md) 和 [docs/笔记格式.md](docs/笔记格式.md)**：尤其不能破坏用户笔记的格式。

开工前先读 `AGENTS.md`，它列了目录分工、验证命令和 Obsidian 红线。
