# DSH WeChat Digest

面向 DeepSeek Harness（DSH）的微信公众号文章精选与推送插件。通过 Wechat2RSS 获取文章，经 OpenAI 兼容接口调用 LLM 精选并生成摘要，最后通过 OneBot HTTP API 发送 QQ 群合并转发消息。

项目使用 Node.js ESM，运行时仅依赖 `node:` 内置模块，无需安装第三方依赖。

## 功能

- 抓取 Wechat2RSS 的 RSS 2.0 内容，提取正文并解码 XML/HTML 实体。
- 从候选文章中筛选高价值内容，生成推荐理由和摘要。
- LLM 失败时自动按原顺序选取前 N 篇，并标记 `llmFailed`。
- 按文章链接去重，跨天重置已推送记录，原子写入 JSON 状态。
- 通过 OneBot 发送合并转发；群转发失败时尝试通用转发 API。
- 同时提供 JavaScript API、Cordis `apply()` 入口与 CLI。

## 环境要求

- Node.js 20 或更高版本。
- 可访问的 Wechat2RSS 源、OpenAI 兼容接口和 OneBot HTTP 服务。
- 仅作为 DSH 插件加载时需要 DeepSeek Harness / Cordis；CLI 和核心模块可独立使用。

## 安装与验证

```sh
git clone https://github.com/dieWehmut/dsh-wechat-digest.git
cd dsh-wechat-digest
npm test
npm run build
```

无需执行 `npm install`。构建将可分发文件复制到 `dist/`，不会改写源码。

DSH 本地插件通过 Harness 的 **Plugins > Add plugin** 选择本仓库目录安装。不要手工改写 profile 的全局 `package.json` 或 `cordis.patch.yml`。本任务只初始化仓库，不代表已安装、启用或验证生产推送。

## 快速开始

先通过环境变量设置实际服务地址、目标群号和 API 凭据，再进行不推送、不写状态的预览：

```sh
export WECHAT_GROUP_ID='your-group-id'
export ONEBOT_URL='http://127.0.0.1:3000'
export LLM_BASE_URL='https://your-llm.example/v1'
export LLM_MODEL='your-model'
export SUB2API_API_KEY='your-api-key'

node lib/index.mjs --dry-run
```

确认输出后运行完整流程：

```sh
node lib/index.mjs
```

> 不带 `--dry-run` 会向配置的 QQ 群发送消息，并更新去重状态。请先核对目标群和 OneBot 服务，避免误发。

### CLI 参数

| 参数 | 说明 |
| --- | --- |
| `--dry-run` | 仅抓取与精选；不推送、不写状态，输出文章预览。 |
| `--force` | 忽略历史去重记录；本轮内重复链接仍会被过滤。 |
| `--no-llm` | 跳过 LLM，按候选原顺序取前 N 篇。 |
| `--pick N` | 设置本轮选取数量，N 为正整数。 |

退出码：`0` 成功或没有新文章；`1` 推送失败；`2` 配置、抓取或未捕获异常；`3` LLM 精选失败并已降级。`--dry-run` 在 LLM 降级时同样返回 `3`。

## 配置

配置优先级：**显式 `options.config` > 环境变量 > 内置默认值**。`cordis.patch.yml` 使用空配置 `{}`，部署差异建议通过环境变量提供；该补丁只注册插件，不创建定时调度。

| 环境变量 | 配置属性 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `WECHAT_FEEDS` | `feedsFilter` | 空 | 公众号名称关键字，逗号分隔，包含匹配。 |
| `WECHAT_RSS_BASE` | `rssBase` | `https://wechat2rss.xlab.app/feed` | Wechat2RSS feed 基础地址。 |
| `WECHAT_GROUP_ID` | `groupId` | 源码中预置的开发环境群号 | **部署前必须改为目标 QQ 群号。** |
| `ONEBOT_URL` | `onebotUrl` | `http://127.0.0.1:3000` | OneBot HTTP 服务地址。 |
| `WECHAT_NODE_NAME` | `nodeName` | `dieKluft` | 合并转发节点显示名。 |
| `WECHAT_NODE_CHAR_LIMIT` | `nodeCharLimit` | `1800` | 单节点字符上限。 |
| `LLM_BASE_URL` | `llmBase` | 源码中预置的开发环境地址 | OpenAI 兼容 API 的 `/v1` 基础地址。 |
| `LLM_MODEL` | `llmModel` | `deepseek-v4.1-flash` | 模型标识。 |
| `SUB2API_API_KEY` | `llmKey` | 空 | LLM API 凭据；不提交到仓库。 |
| `WECHAT_PICK` | `pickCount` | `5` | 每轮精选数量。 |
| `WECHAT_STATE` | `stateFile` | `/root/.dsh/state/wechat-digest/state.json` | 去重状态文件路径。 |

其他可通过 `options.config` 覆盖的属性：`feeds`、`candidateCap`（25）、`httpTimeoutMs`（15000）、`llmTimeoutMs`（120000）、`textSliceLen`（6000）、`promptSliceLen`（1500）。内置公众号为机器之心、新智元、量子位。目标规划中的 `llm-pi-ai` 与可选 `dsh-shared-memory` 尚未接入；当前 LLM 由 `lib/selector.mjs` 直接请求 OpenAI 兼容接口，状态默认保存在本地。

凭据与本地 `.env` 文件已列入 `.gitignore`。环境变量不会自动读取 `.env` 文件，需由进程管理器或部署环境注入。

## API 文档

### 顶层与核心入口

```js
import { apply, run } from 'dsh-wechat-digest';
```

#### `run(options?) => Promise<RunResult>`

执行一次抓取 → 去重 → 精选 → 推送流程。

`options` 支持：

- `dryRun: boolean`：不推送、不写状态。
- `force: boolean`：忽略已发送链接记录。
- `noLlm: boolean`：不调用 LLM，使用顺序降级选择。
- `pickCount: number`：覆盖精选数量。
- `config: object`：显式配置覆盖，字段见上表。
- `env: object`：注入环境变量，便于测试。
- `logger(level, message, extra?)`：结构化日志回调。
- `date: string`：指定 `YYYY-MM-DD`，便于测试和状态轮转。

返回 `RunResult`：`{ code, fetched, fresh, picked, llmFailed, pushed, items }`。其中 `items` 为精选文章，`code` 含义同 CLI 退出码。正常业务失败通过结果返回；非预期异常可能直接 reject。

#### `apply(ctx, options?)`

Cordis 插件入口。注册 `wechatDigest` service（`ctx.set` 可用时）及 `wechat-digest/run` 事件处理器；事件参数可包含 `run()` 的选项。当前**不注册定时器**，调度需另行配置。

### 配置：`dsh-wechat-digest/config`

- `resolveConfig(options?, env?)`：合并并校验配置，返回 `WechatDigestConfig`。
- `filterFeeds(filter, all?)`：按名称关键字筛选内置 feed。
- `DEFAULTS`：默认配置常量。
- `ALL_FEEDS`：内置公众号源列表。

### 抓取：`dsh-wechat-digest/fetcher`

- `httpGet(url, options?)`：HTTP GET，支持超时与有限重定向。
- `fetchAll(feeds, options?)`：并行抓取多个 feed，返回 `{ articles, failures }`。
- `fetchFeed(feed, options)`：抓取并解析单个 feed。
- `parseFeed(xml, sourceName, options?)`：解析 RSS 2.0 文章。
- `decodeEntities(text)`、`stripHtml(html)`、`unwrapCdata(text)`：正文解码与清理。

### 精选：`dsh-wechat-digest/selector`

- `selectWithLlm(candidates, config)`：调用 LLM，返回含 `reason`、`summary` 的文章。
- `buildPrompt(candidates, options)`：生成编辑精选提示词。
- `chatCompletions(connection, payload)`：请求 `/chat/completions`。
- `extractJson(text)`：从模型文本中提取 JSON 对象。
- `fallbackPick(candidates, config)`：不调 LLM 的顺序降级选择。

### 推送：`dsh-wechat-digest/publisher`

- `publish(items, config)`：查询机器人账号并发送合并转发，必要时尝试备用 API。
- `renderItem(item)`、`buildForwardNodes(items, options)`：生成转发内容。
- `onebotPost(connection, action, payload)`：OneBot HTTP POST。
- `getLoginUin(connection)`：读取 `get_login_info` 的机器人 QQ 号。

### 状态：`dsh-wechat-digest/state`

- `readState(file, options?)`：读取状态；文件不存在或损坏时默认回退为空状态，`strict` 模式抛出错误。
- `writeState(file, state)`：通过临时文件加 rename 原子写入。
- `emptyState(date?)`、`todayKey(date?)`：创建状态及本地日期键。
- `rollover(state, date?)`：跨天清空已发送列表。
- `filterFresh(items, state, options?)`：过滤本轮重复和历史已发送链接。
- `markSent(state, pushed, options?)`：记录推送成功的链接与时间戳。

### 错误：`dsh-wechat-digest/errors`

`WechatDigestError` 为带 `code`、可选 `cause` 和 `details` 的基础错误。子类包括：

| 错误类 | `code` |
| --- | --- |
| `ConfigError` | `CONFIG_ERROR` |
| `FetchError` | `FETCH_ERROR` |
| `LlmError` | `LLM_ERROR` |
| `PublishError` | `PUBLISH_ERROR` |
| `StateError` | `STATE_ERROR` |

## 测试与构建

```sh
npm test
npm run test:coverage
npm run test:unit
npm run test:integration
npm run test:e2e
npm run build
npm run publish:check
```

测试基于 `node:test`；单元测试由独立测试协作者维护。构建仅复制原生 ESM 文件，不需要打包器。`publish:check` 执行 `npm pack --dry-run` 检查包内容，**不会提交、推送或发布**。GitHub Actions 在 Node.js 20、22、24 上运行语法检查、测试和构建。

## 项目结构

```text
dsh-wechat-digest/
├── lib/index.mjs           # Cordis、包入口与 CLI
├── lib/                    # 核心流水线与适配器
├── client/                 # 设置页预留目录
├── tests/{unit,integration,e2e}/
├── scripts/                # 构建、测试、发布前检查
├── .github/workflows/ci.yml
├── cordis.patch.yml        # DSH 加载补丁模板
└── icon.svg
```

## 贡献

修改前运行 `npm test` 与 `npm run build`。代码遵循 ESM 与零外部运行时依赖约束；新增功能应包含分层测试、稳定错误码与结构化日志。版本遵循语义化版本规范，变更写入 [CHANGELOG.md](./CHANGELOG.md)。

## 许可证

[MIT](./LICENSE) © 2026 dieWehmut。
