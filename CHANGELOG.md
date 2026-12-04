# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 格式，版本号遵循 [语义化版本](https://semver.org/lang/zh-CN/)。

## [0.1.0] - 2026-12-05

### Added

- 初始化 Node.js ESM 零外部依赖项目结构与 DSH bundle 清单。
- 添加 Wechat2RSS 抓取、RSS 2.0 解析和正文清理。
- 添加 OpenAI 兼容接口的 LLM 精选、摘要与顺序降级策略。
- 添加 OneBot 合并转发推送和备用 API 尝试。
- 添加按链接去重、跨天轮转及原子 JSON 状态写入。
- 添加统一领域错误、`run()` 流水线、Cordis `apply()` 和 CLI。
- 添加配置默认值、环境变量覆盖、客户端预留目录和构建/测试/发布前检查脚本。
- 添加 Node.js 内置测试运行器的单元测试与测试目录。
- 添加 GitHub Actions CI、项目 README、MIT 许可证和自包含 SVG 图标。

### Notes

- 插件不创建定时调度，需通过 CLI、cron 或 `wechat-digest/run` 事件触发。
- `llm-pi-ai` 和可选 `dsh-shared-memory` 尚未接入。
- 首次真实推送前需核对群号、服务地址、API 凭据，并先使用 `--dry-run`。
