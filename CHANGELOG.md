# Changelog

本项目遵循 [Keep a Changelog](https://keepachangelog.com/zh-CN/1.1.0/) 格式，版本号遵循[语义化版本](https://semver.org/lang/zh-CN/)。

## [0.1.3] · 2026-12-08

- fix: require the shared `dsh-digest-delivery@^0.2.0` peer so joint installation with the other digest plugins does not leave PDF delivery without its runtime module.
- fix: normalize trusted Unicode `file:` module URLs through `fileURLToPath()` / `pathToFileURL()` while rejecting credentials, ports, query strings, fragments, controls and encoded path separators. Keep the module local and explicitly configured.
- test: exercise the real shared PDF entry from a Unicode path and keep the existing group-only target contract explicit.

## [0.1.2] · 2026-12-06

- fix: support the real shared PDF entry file URL and local absolute paths while preserving legacy text delivery.
- fix: keep shared PDF failures as PUBLISH_ERROR, disable duplicate retries in the legacy transport, and record delivery only after success.
- fix: ship @deepseek-ai/schemastery and saxes as runtime dependencies.
- fix: reject PDF delivery without a non-empty OneBot token (`WECHAT_ONEBOT_TOKEN`) before any upload, reporting `details.reason` `MISSING_ONEBOT_TOKEN`.
- fix: only treat a OneBot receipt as confirmed when `status` is `ok`, `retcode` is the safe integer `0` and `data` is present and non-null; unconfirmed receipts no longer write deduplication state.

## [0.1.1] · 2026-12-05

- fix: raise feed response limit to 4MiB for large public-account feeds like 量子位.

## [0.1.0] · 未发布

- 添加 Wechat2RSS 多来源抓取、限长 RSS 2.0 解析、按链接去重及推荐理由、摘要。
- 提供无模型规则推荐、原生 DSH Host 模型路由和可选 OpenAI 兼容 HTTP 端点。插件不需要复制 DSH 凭证。
- 注册只读的 `wechat_digest_preview`；CLI 默认预览。可信调用如需发送，必须同时显式启用 OneBot 和本轮发送，收到成功回执后才写状态。
- 添加回环集成、隔离 DSH Host 验证、Node 20/22/24 CI 和手动本地制品打包工作流。
