import { homedir } from 'node:os';
import { isAbsolute, join, normalize } from 'node:path';
import Schema from '@deepseek-ai/schemastery';
import { ConfigError } from './errors.mjs';
import { endpointUrl } from './http.mjs';

export const ALL_FEEDS = Object.freeze([
  Object.freeze({ name: '机器之心', id: '51e92aad2728acdd1fda7314be32b16639353001' }),
  Object.freeze({ name: '新智元', id: 'ede30346413ea70dbef5d485ea5cbb95cca446e7' }),
  Object.freeze({ name: '量子位', id: '7131b577c61365cb47e81000738c10d872685908' }),
]);

export const DEFAULTS = Object.freeze({
  rssBase: 'https://wechat2rss.xlab.app/feed',
  sendEnabled: false,
  nodeName: '公众号精选',
  nodeCharLimit: 1800,
  llmMode: 'none',
  pickCount: 5,
  candidateCap: 25,
  httpTimeoutMs: 15000,
  llmTimeoutMs: 45000,
  stateFile: join(homedir(), '.local', 'state', 'dsh-wechat-digest', 'state.json'),
  textSliceLen: 6000,
  promptSliceLen: 1000,
  delivery: Object.freeze({ mode: 'text' }),
});

const LIMITS = {
  groupId: [1, Number.MAX_SAFE_INTEGER], nodeCharLimit: [100, 3000],
  pickCount: [1, 12], candidateCap: [1, 40],
  httpTimeoutMs: [1, 30000], llmTimeoutMs: [1, 120000],
  textSliceLen: [1, 12000], promptSliceLen: [1, 2000],
};
const FIELD_ENV = {
  feedsFilter: 'WECHAT_FEEDS', rssBase: 'WECHAT_RSS_BASE', sendEnabled: 'WECHAT_SEND_ENABLED',
  groupId: 'WECHAT_GROUP_ID', onebotUrl: 'WECHAT_ONEBOT_URL', onebotToken: 'WECHAT_ONEBOT_TOKEN',
  nodeName: 'WECHAT_NODE_NAME', nodeCharLimit: 'WECHAT_NODE_CHAR_LIMIT', llmMode: 'WECHAT_LLM_MODE',
  llmProvider: 'WECHAT_LLM_PROVIDER', llmBase: 'WECHAT_LLM_BASE_URL', llmModel: 'WECHAT_LLM_MODEL',
  llmKey: 'WECHAT_LLM_API_KEY', pickCount: 'WECHAT_PICK', candidateCap: 'WECHAT_CANDIDATE_CAP',
  httpTimeoutMs: 'WECHAT_HTTP_TIMEOUT_MS', llmTimeoutMs: 'WECHAT_LLM_TIMEOUT_MS',
  stateFile: 'WECHAT_STATE', textSliceLen: 'WECHAT_TEXT_SLICE_LEN', promptSliceLen: 'WECHAT_PROMPT_SLICE_LEN',
  deliveryMode: 'WECHAT_DELIVERY_MODE',
};
const MODES = ['none', 'host', 'http'];
const FEED_ID = /^[A-Za-z0-9_-]{1,128}$/;
const LINE = /^[^\p{Cc}\p{Bidi_Control}]+$/u;
const SECRET = /^[\x21-\x7e]{1,4096}$/;
const MAX_FEEDS = 12;

function integerSchema(key) {
  const [min, max] = LIMITS[key];
  return Schema.number().step(1).min(min).max(max).description(`${min}–${max}`);
}

/** DSH Settings schema. Defaults and environment fallback are resolved only at activation. */
export const Config = Schema.object({
  feeds: Schema.array(Schema.object({
    name: Schema.string().required(),
    id: Schema.string().pattern(FEED_ID).required(),
  })).min(1).max(MAX_FEEDS).default(undefined).description('Wechat2RSS 订阅源（name / id）'),
  feedsFilter: Schema.string().description('逗号分隔，用名称过滤内置源'),
  rssBase: Schema.string().description('Wechat2RSS 基础地址（HTTPS 或回环 HTTP）'),
  llmMode: Schema.union(MODES).description('none：摘录；host：DSH 已配置路由；http：独立兼容端点'),
  llmProvider: Schema.string().description('host 模式下的 DSH provider 路由名'),
  llmModel: Schema.string().description('host / http 模式的模型 ID'),
  llmBase: Schema.string().description('http 模式的 OpenAI 兼容 API base'),
  sendEnabled: Schema.boolean().description('允许受信任代码显式发送；预览工具始终不发送'),
  onebotUrl: Schema.string().description('OneBot 地址，无默认值'),
  groupId: integerSchema('groupId'),
  nodeName: Schema.string().description('OneBot 转发节点名'),
  nodeCharLimit: integerSchema('nodeCharLimit'),
  pickCount: integerSchema('pickCount'),
  candidateCap: integerSchema('candidateCap'),
  httpTimeoutMs: integerSchema('httpTimeoutMs'),
  llmTimeoutMs: integerSchema('llmTimeoutMs'),
  stateFile: Schema.string().description('状态文件绝对路径'),
  textSliceLen: integerSchema('textSliceLen'),
  promptSliceLen: integerSchema('promptSliceLen'),
  delivery: Schema.object({
    mode: Schema.union([Schema.const('text'), Schema.const('pdf')]).default('text').description('QQ 投递格式：原文合并转发或 PDF 文件'),
    filename: Schema.string().description('可选 PDF 文件名'),
    fontPath: Schema.string().description('可选 PDF 字体文件路径'),
  }).description('默认 text；可选 PDF，需要单独安装 dsh-digest-delivery'),
});

/** 用逗号分隔的名称关键字过滤内置源。 */
export function filterFeeds(filter, all = ALL_FEEDS) {
  if (!filter) return [...all];
  const keys = filter.split(',').map((key) => key.trim()).filter(Boolean);
  return keys.length ? all.filter((feed) => keys.some((key) => feed.name.includes(key))) : [...all];
}

function boundedLine(value, field, max, allowEmpty = false) {
  if (typeof value !== 'string' || value.length > max || (!LINE.test(value) && !(allowEmpty && value === ''))) {
    throw new ConfigError(`非法 ${field}`);
  }
  const clean = value.trim();
  if (!clean && !allowEmpty) throw new ConfigError(`非法 ${field}`);
  return clean;
}

function base(value, field) {
  try {
    if (typeof value !== 'string' || !value || value.length > 2048) throw new Error();
    const url = endpointUrl(value);
    if (url.href.includes('?') || url.href.includes('#')) throw new Error();
    return url.href.replace(/\/+$/, '');
  } catch {
    throw new ConfigError(`非法 ${field}：必须为无凭证、查询参数或片段的 HTTPS 或回环 HTTP 地址`);
  }
}

function secret(value, field) {
  if (value === undefined || value === '') return '';
  if (typeof value !== 'string' || !SECRET.test(value)) throw new ConfigError(`非法 ${field}`);
  return value;
}

/** Explicit options > deployment variables > safe defaults. Never reads generic DSH/model credentials. */
export function resolveConfig(options = {}, env = process.env) {
  const get = (key) => options[key] ?? env[FIELD_ENV[key]] ?? DEFAULTS[key];
  const filter = boundedLine(get('feedsFilter') ?? '', 'feedsFilter', 512, true);
  const feeds = options.feeds ?? filterFeeds(filter);
  if (!Array.isArray(feeds) || !feeds.length || feeds.length > MAX_FEEDS) {
    throw new ConfigError(`feeds 必须包含 1–${MAX_FEEDS} 个订阅源`);
  }
  const names = new Set();
  const ids = new Set();
  const sources = feeds.map((feed) => {
    const name = boundedLine(feed?.name, 'feed.name', 80);
    if (typeof feed?.id !== 'string' || !FEED_ID.test(feed.id) || ids.has(feed.id) || names.has(name)) {
      throw new ConfigError('非法或重复的 feed id/name');
    }
    names.add(name);
    ids.add(feed.id);
    return { name, id: feed.id };
  });
  const cfg = { feeds: sources, rssBase: base(get('rssBase'), 'rssBase') };
  const delivery = options.delivery ?? (env.WECHAT_DELIVERY_MODE === undefined ? DEFAULTS.delivery : { mode: env.WECHAT_DELIVERY_MODE });
  if (!delivery || typeof delivery !== 'object' || Array.isArray(delivery)) throw new ConfigError('delivery 必须是对象');
  const deliveryMode = options.delivery?.mode ?? env.WECHAT_DELIVERY_MODE ?? delivery.mode ?? 'text';
  if (!['text', 'pdf'].includes(deliveryMode)) throw new ConfigError('delivery.mode / WECHAT_DELIVERY_MODE 仅支持 text 或 pdf');
  cfg.delivery = { mode: deliveryMode };
  for (const key of ['filename', 'fontPath']) {
    if (delivery[key] === undefined) continue;
    if (typeof delivery[key] !== 'string' || !delivery[key].trim() || delivery[key].length > 4096) throw new ConfigError(`delivery.${key} 必须是非空字符串`);
    cfg.delivery[key] = delivery[key].trim();
  }
  for (const [key, [min, max]] of Object.entries(LIMITS)) {
    const value = get(key);
    if (value === undefined && key === 'groupId') continue;
    const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
    if (!Number.isSafeInteger(number) || number < min || number > max) throw new ConfigError(`非法 ${key}：需要 ${min}–${max} 的整数`);
    cfg[key] = number;
  }
  if (cfg.pickCount > cfg.candidateCap) throw new ConfigError('pickCount 不能大于 candidateCap');
  const flag = get('sendEnabled');
  if (![true, false, 'true', 'false', '1', '0'].includes(flag)) throw new ConfigError('非法 sendEnabled：使用 true/false 或 1/0');
  cfg.sendEnabled = flag === true || flag === 'true' || flag === '1';
  const onebotUrl = get('onebotUrl');
  if (onebotUrl !== undefined) cfg.onebotUrl = base(onebotUrl, 'onebotUrl');
  if (cfg.sendEnabled && (!cfg.groupId || !cfg.onebotUrl)) throw new ConfigError('启用发送需要显式配置 groupId 和 onebotUrl');
  if (cfg.sendEnabled) cfg.onebotToken = secret(get('onebotToken'), 'onebotToken');
  cfg.nodeName = boundedLine(get('nodeName'), 'nodeName', 80);
  const file = boundedLine(get('stateFile'), 'stateFile', 4096);
  if (!isAbsolute(file)) throw new ConfigError('stateFile 必须是非空的绝对路径');
  cfg.stateFile = normalize(file);
  cfg.llmMode = get('llmMode');
  if (!MODES.includes(cfg.llmMode)) throw new ConfigError('非法 llmMode：需要 none、host 或 http');
  if (cfg.llmMode !== 'none') cfg.llmModel = boundedLine(get('llmModel'), 'llmModel', 200);
  if (cfg.llmMode === 'host') cfg.llmProvider = boundedLine(get('llmProvider'), 'llmProvider', 200);
  if (cfg.llmMode === 'http') {
    cfg.llmBase = base(get('llmBase'), 'llmBase');
    cfg.llmKey = secret(get('llmKey'), 'llmKey');
  }
  return cfg;
}
