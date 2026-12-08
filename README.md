# 微信公众号精选 · DSH WeChat Digest

从 Wechat2RSS 拉取订阅，按原文链接去重，按来源展示精选、推荐理由和摘要。**安装及调用默认只读**：不发消息、不写去重状态、不启动定时任务。

> 此仓库的 bundle 尚未发布。公开 npm 上的同名包不是本项目；只使用你已核验的本地检出或本地 tarball。

## 运行环境

| 场景 | 要求 |
| --- | --- |
| 独立 CLI / 库 | Node.js `20.19+`、`22.13+` 或 `24.x`（限这三个主版本） |
| DSH Host | 插件兼容范围 `>=0.2.2-rc.5 <0.3.0`；在 `0.2.2-rc.5` 上通过隔离测试。该 DSH 版本本身要求 Node.js `>=24.9.0`。 |

## DSH：本地加载与预览

在可信本地检出中运行 `npm ci --ignore-scripts` 后，可通过 `dsh plugin --profile <名称> add /absolute/path/to/dsh-wechat-curator` 将本包安装进所需 profile，或使用构建后经校验的本地 tarball 安装。[bundle 补丁](./cordis.patch.yml) 通过包名加载已安装的 Host 入口；它不适合作为检出目录中的独立 `--patch` overlay。Host `apply(ctx, config)` 加载时注册 `wechat_digest_preview`，不访问网络；模型调用该工具只传 `{}`，不能选择目标地址、切换模型、修改订阅或发送。

可在所需 profile 的独立本地 overlay 中覆盖同一个插件 ID 的配置。以下是仅回环 RSS 的示例，`name` 用于分组，`id` 对应 `<rssBase>/<id>.xml`。在你选定的开发环境中，从检出目录加载示例配置：`dsh tui --patch ./wechat-local.yml`，overlay 内容如下：

```yaml
- id: dsh-wechat-curator
  config:
    rssBase: http://127.0.0.1:8765/feed
    feeds:
      - { name: 本地测试号, id: demo }
    pickCount: 3
    sendEnabled: false
    llmMode: none
```

卸载插件会移除工具及 `wechatDigest` 服务，并取消进行中的 RSS/模型调用。未设置 `feeds` 时使用三个默认来源（机器之心、新智元、量子位）；默认 RSS 基础地址是 `https://wechat2rss.xlab.app/feed`。部署方须自行决定是否信任该订阅服务。

### 模型路径：无需复制 DSH 凭证

| 配置 | 调用 | 凭证 |
| --- | --- | --- |
| `llmMode: none`，默认 | 不请求模型。按来源轮换，同源优先较新的条目，并明确标出规则理由和正文节选。 | 无 |
| `llmMode: host` | DSH Host 原生 `ctx.llm.stream()`，显式填 `llmProvider` 和 `llmModel`；Host 须有该路由的已配置适配器。不自动沿用当前会话模型。 | 沿用 Host 适配器自己的配置，不读取或复制 DSH key、账号或 token。 |
| `llmMode: http` | 独立 OpenAI 兼容端点，配置 `llmBase`（如 `https://inference.example/v1`）和 `llmModel`，请求 `POST /chat/completions`。 | 仅当该端点需要时，在进程环境中设置该端点专用的 `WECHAT_LLM_API_KEY`。 |

模型只收到单次请求的系统指令和限长候选文字，不包含聊天历史、原文链接或工具列表。使用 `host` / `http` 会将订阅候选文字发给所选模型服务。路由不可用、超时或返回无效时降级到规则推荐，结果标记 `llmFailed: true`。

### 配置与发送边界

Host 导出的 [配置 schema](./lib/config.mjs) 对布尔值、数字、模式及订阅源结构做类型校验；运行时另校验跨字段和地址。优先级为显式配置 > 专用环境变量 > 默认值。凭证不在 Host schema 中；不要写入 YAML、命令历史或源代码。

| 配置项 | 环境变量 | 默认 / 限制 |
| --- | --- | --- |
| `rssBase`, `feeds`, `feedsFilter` | `WECHAT_RSS_BASE`, —, `WECHAT_FEEDS` | `feeds` 最多 12 源，名称与 ID 不重复；`feedsFilter` 按逗号分隔匹配内置源名称。 |
| `pickCount`, `candidateCap` | `WECHAT_PICK`, `WECHAT_CANDIDATE_CAP` | 5、25；最多 12、40，精选上限不能大于候选上限。 |
| `httpTimeoutMs`, `llmTimeoutMs` | `WECHAT_HTTP_TIMEOUT_MS`, `WECHAT_LLM_TIMEOUT_MS` | 15 s、45 s；最大 30 s、120 s。 |
| `textSliceLen`, `promptSliceLen` | `WECHAT_TEXT_SLICE_LEN`, `WECHAT_PROMPT_SLICE_LEN` | 6000、1000；最大 12000、2000。 |
| `llmMode`, `llmProvider`, `llmModel`, `llmBase` | `WECHAT_LLM_MODE`, `WECHAT_LLM_PROVIDER`, `WECHAT_LLM_MODEL`, `WECHAT_LLM_BASE_URL` | 详见模型路径，不内置账户、模型 ID 或地址。 |
| `sendEnabled`, `onebotUrl`, `groupId` | `WECHAT_SEND_ENABLED`, `WECHAT_ONEBOT_URL`, `WECHAT_GROUP_ID` | 默认 `false`、无地址、无群号。 |
| `nodeName`, `nodeCharLimit` | `WECHAT_NODE_NAME`, `WECHAT_NODE_CHAR_LIMIT` | 公众号精选、1800 字符；每节点限制为 100–3000。 |
| `stateFile` | `WECHAT_STATE` | `~/.local/state/dsh-wechat-digest/state.json`；保留旧路径，不迁移已有发送状态；可设其他绝对路径。 |
| `delivery.mode` | `WECHAT_DELIVERY_MODE` | `text`（默认，原合并转发行为）或 `pdf`。PDF 需可选安装 `dsh-digest-delivery`，可用 `DSH_DIGEST_DELIVERY_MODULE=file:///...` 指定受信任模块。 |

只有受信任的 CLI `--send` 或 `run({ send: true })` 才能请求发送，还必须显式启用 `sendEnabled`，并配置目标群与 OneBot 地址。模型可见工具即便在启用发送的部署里也不能发送。OneBot 认证仅使用 `WECHAT_ONEBOT_TOKEN`：文本模式可留空，PDF 模式必须提供非空令牌。合并转发使用纯文本段，文章里的 CQ 文本不会变成 @ 或图片。只有 OneBot 明确返回 action 不支持（HTTP 404/405 或 retcode 1404）才切换备用 action；状态不明时不会自动重试。生产 OneBot 实现未联测。

RSS、HTTP 模型和 OneBot 基础地址须为 HTTPS，或字面量 `127.0.0.1` / `[::1]` 的 HTTP；不允许 URL 凭证、查询参数或片段。RSS 仅允许同源重定向，POST 不跟随重定向。RSS 按源限 4 MiB / 100 篇并拒绝 DTD；模型 HTTP / OneBot 响应分别限 128 KiB / 64 KiB。模型不能替换原文链接，也不会自动访问文章链接；RSS 与模型文字始终是数据而不是指令。

同轮与同日按规范化原文链接去重（去掉 URL 片段、保留查询参数）；跨本地日历日重新统计。仅收到 OneBot 成功回执（`status` 为 `ok`、`retcode` 为整数 `0`，且 `data` 存在且非 `null`）时写去重状态；`data` 缺失、为 `null` 或回执为 `async` 都视为未确认，不写状态、不自动重试；`--force` 忽略当日历史，不取消同轮去重，也不会跳过发送成功后的记录。发送应由单个受信任进程串行运行。

## 投递格式

`delivery.mode` 支持 `text`（默认）和 `pdf`，也可用 `WECHAT_DELIVERY_MODE` 设置；显式配置优先于环境变量。默认文本仍使用原有合并转发，不需要额外运行依赖；共享包不会修改本包的 Feed 抓取、筛选或配置行为。

PDF 模式需要显式安装兼容的 `dsh-digest-delivery@^0.2.0`，并检查共享包确实落盘且可导入；该可选 peer 当前不在 npm 公共 registry，本次使用经审计的 GitHub Release tarball。共享包使用 `pdfkit` 渲染并通过 OneBot `upload_group_file` 上传。其 `pdfkit` 是共享包的运行依赖，安装包本身不内嵌该依赖。`delivery.filename` 可选填 `.pdf` 文件名，`delivery.fontPath` 可选填中文字体路径。模块解析失败时，可用受信任的 `DSH_DIGEST_DELIVERY_MODULE=file:///...` 指向共享包入口；请勿在不受信任的配置中设置它。私聊账号不能替代 `groupId`。PDF 模式还需要非空的 OneBot 访问令牌（`WECHAT_ONEBOT_TOKEN`）；缺少或为空时在任何上传前以 `PUBLISH_ERROR` 拒绝，`details.reason` 为 `MISSING_ONEBOT_TOKEN`。只有 OneBot 明确确认投递成功（回执必须含非 `null` 的 `data`）才写去重状态，失败不自动重试。

## 独立 CLI

```sh
npm ci --ignore-scripts
npm run cli -- --help
npm run cli -- --dry-run --pick 3   # --dry-run 可省略；默认仅预览
npm run cli -- --no-llm             # 即使配置了模型也仅使用规则推荐
```

退出码：`0` 运行正常；`1` OneBot 未确认或发送冲突；`2` 配置错误、无可用订阅或无法运行；`3` 模型失败，已返回规则推荐（若显式发送且 `pushed` 为真，不要仅因为退出码 3 就重发）。

## 开发与验证

```sh
npm ci --ignore-scripts
npm run check
npm run lint
npm run test:coverage     # 单元 + HTTP 回环集成；只统计 lib/，行覆盖率 >=81%
npm run build
npm run pack:check        # 比对源目录和 dist 的 npm pack 白名单

# 可选：使用本机已经安装的准确版本，只创建临时 DSH Home 和回环模拟服务
WECHAT_TEST_DSH_MANIFEST=/absolute/path/to/@deepseek-ai/dsh/package.json npm run test:host

# 可选：使用已安装的跨仓 dsh-digest-delivery 入口；只调用回环模拟 OneBot
WECHAT_TEST_DELIVERY_MODULE=file:///absolute/path/to/dsh-digest-delivery/src/index.js npm run test:unit
# 路径含非 ASCII 字符时，file:// URL 须做 percent-encoding，或直接给本地绝对路径
WECHAT_TEST_DELIVERY_MODULE=/absolute/path/to/dsh-digest-delivery/src/index.js npm run test:unit
```

[CI](./.github/workflows/ci.yml) 在 Node.js 20、22、24 上运行 mock 测试与覆盖率门槛；另检查 lint、构建和打包白名单。[手动产物工作流](./.github/workflows/release.yml) 只验证并上传 Actions tarball，不创建 Git 标签、GitHub Release 或 npm 发布。测试不连接生产 RSS、模型或 OneBot。

[贡献指南](./CONTRIBUTING.md) · [变更记录](./CHANGELOG.md) · [MIT 许可证](./LICENSE)
