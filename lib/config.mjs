/**
 * @module config
 * 配置管理：默认值 + 环境变量覆盖 + 显式传入覆盖。
 *
 * 优先级：显式 options > 环境变量 > 默认值。
 * 校验在 {@link resolveConfig} 末尾进行；非法值抛 {@link ConfigError}。
 *
 * @typedef {Object} FeedSource
 * @property {string} name 公众号显示名
 * @property {string} id Wechat2RSS 分配的 feed id
 *
 * @typedef {Object} WechatDigestConfig
 * @property {FeedSource[]} feeds 抓取的公众号列表
 * @property {string} rssBase Wechat2RSS 基础 URL（末尾不带 /）
 * @property {number} groupId QQ 群号
 * @property {string} onebotUrl OneBot HTTP 服务地址
 * @property {string} nodeName 合并转发节点显示名
 * @property {number} nodeCharLimit 单个转发节点字符上限
 * @property {string} llmBase OpenAI 兼容接口 base URL
 * @property {string} llmModel 模型 id
 * @property {string} llmKey API key（可空，依赖上游默认）
 * @property {number} pickCount 每轮精选数量
 * @property {number} candidateCap 送入 LLM 的候选上限
 * @property {number} httpTimeoutMs HTTP 请求超时
 * @property {number} llmTimeoutMs LLM 请求超时
 * @property {string} stateFile 状态文件绝对路径
 * @property {number} textSliceLen 单篇文章正文截断长度
 * @property {number} promptSliceLen prompt 中每篇正文节选长度
 */

import { ConfigError } from './errors.mjs';

/** 内置公众号源列表 */
export const ALL_FEEDS = Object.freeze([
  Object.freeze({ name: '机器之心', id: '51e92aad2728acdd1fda7314be32b16639353001' }),
  Object.freeze({ name: '新智元', id: 'ede30346413ea70dbef5d485ea5cbb95cca446e7' }),
  Object.freeze({ name: '量子位', id: '7131b577c61365cb47e81000738c10d872685908' }),
]);

/** 默认配置（无环境变量时使用） */
export const DEFAULTS = Object.freeze({
  rssBase: 'https://wechat2rss.xlab.app/feed',
  groupId: 866863654,
  onebotUrl: 'http://127.0.0.1:3000',
  nodeName: 'dieKluft',
  nodeCharLimit: 1800,
  llmBase: 'http://192.168.50.10:8080/v1',
  llmModel: 'deepseek-v4.1-flash',
  pickCount: 5,
  candidateCap: 25,
  httpTimeoutMs: 15000,
  llmTimeoutMs: 120000,
  stateFile: '/root/.dsh/state/wechat-digest/state.json',
  textSliceLen: 6000,
  promptSliceLen: 1500,
});

/**
 * 解析 WECHAT_FEEDS 环境变量：逗号分隔的公众号名关键字，命中包含匹配。
 * @param {string} filter
 * @param {FeedSource[]} [all]
 * @returns {FeedSource[]}
 */
export function filterFeeds(filter, all = ALL_FEEDS) {
  if (!filter) return [...all];
  const keys = filter.split(',').map((k) => k.trim()).filter(Boolean);
  if (!keys.length) return [...all];
  return all.filter((f) => keys.some((k) => f.name.includes(k)));
}

/**
 * 将字符串安全转为数字（失败返回 fallback）。
 * @param {unknown} v
 * @param {number} fallback
 * @returns {number}
 */
function toNumber(v, fallback) {
  if (v === undefined || v === null || v === '') return fallback;
  const n = Number(v);
  return Number.isFinite(n) ? n : fallback;
}

/**
 * 解析最终配置。
 * @param {Partial<WechatDigestConfig> & {feedsFilter?: string}} [options] 显式覆盖
 * @param {Record<string, string|undefined>} [env] 环境变量（默认 process.env）
 * @returns {WechatDigestConfig}
 * @throws {ConfigError}
 */
export function resolveConfig(options = {}, env = process.env) {
  const feedsFilter = options.feedsFilter ?? env.WECHAT_FEEDS ?? '';
  const feeds = options.feeds ?? filterFeeds(feedsFilter);

  /** @type {WechatDigestConfig} */
  const cfg = {
    feeds,
    rssBase: options.rssBase ?? env.WECHAT_RSS_BASE ?? DEFAULTS.rssBase,
    groupId: toNumber(options.groupId ?? env.WECHAT_GROUP_ID, DEFAULTS.groupId),
    onebotUrl: options.onebotUrl ?? env.ONEBOT_URL ?? DEFAULTS.onebotUrl,
    nodeName: options.nodeName ?? env.WECHAT_NODE_NAME ?? DEFAULTS.nodeName,
    nodeCharLimit: toNumber(options.nodeCharLimit ?? env.WECHAT_NODE_CHAR_LIMIT, DEFAULTS.nodeCharLimit),
    llmBase: options.llmBase ?? env.LLM_BASE_URL ?? DEFAULTS.llmBase,
    llmModel: options.llmModel ?? env.LLM_MODEL ?? DEFAULTS.llmModel,
    llmKey: options.llmKey ?? env.SUB2API_API_KEY ?? '',
    pickCount: toNumber(options.pickCount ?? env.WECHAT_PICK, DEFAULTS.pickCount),
    candidateCap: toNumber(options.candidateCap, DEFAULTS.candidateCap),
    httpTimeoutMs: toNumber(options.httpTimeoutMs, DEFAULTS.httpTimeoutMs),
    llmTimeoutMs: toNumber(options.llmTimeoutMs, DEFAULTS.llmTimeoutMs),
    stateFile: options.stateFile ?? env.WECHAT_STATE ?? DEFAULTS.stateFile,
    textSliceLen: toNumber(options.textSliceLen, DEFAULTS.textSliceLen),
    promptSliceLen: toNumber(options.promptSliceLen, DEFAULTS.promptSliceLen),
  };

  // 校验
  if (!Array.isArray(cfg.feeds) || cfg.feeds.length === 0) {
    throw new ConfigError('feeds 不能为空');
  }
  for (const f of cfg.feeds) {
    if (!f || typeof f.name !== 'string' || typeof f.id !== 'string' || !f.id) {
      throw new ConfigError(`非法 feed 项：${JSON.stringify(f)}`);
    }
  }
  if (!Number.isInteger(cfg.groupId) || cfg.groupId <= 0) {
    throw new ConfigError(`非法 groupId：${cfg.groupId}`);
  }
  if (cfg.pickCount <= 0 || !Number.isInteger(cfg.pickCount)) {
    throw new ConfigError(`非法 pickCount：${cfg.pickCount}`);
  }
  if (cfg.candidateCap <= 0 || !Number.isInteger(cfg.candidateCap)) {
    throw new ConfigError(`非法 candidateCap：${cfg.candidateCap}`);
  }
  if (!/^https?:\/\//.test(cfg.rssBase)) {
    throw new ConfigError(`非法 rssBase：${cfg.rssBase}`);
  }
  if (!/^https?:\/\//.test(cfg.onebotUrl)) {
    throw new ConfigError(`非法 onebotUrl：${cfg.onebotUrl}`);
  }
  if (!/^https?:\/\//.test(cfg.llmBase)) {
    throw new ConfigError(`非法 llmBase：${cfg.llmBase}`);
  }
  if (cfg.nodeCharLimit < 100) {
    throw new ConfigError(`nodeCharLimit 太小：${cfg.nodeCharLimit}`);
  }
  if (cfg.httpTimeoutMs <= 0 || cfg.llmTimeoutMs <= 0) {
    throw new ConfigError('超时时间必须为正数');
  }
  if (!cfg.stateFile || typeof cfg.stateFile !== 'string') {
    throw new ConfigError('stateFile 必须是非空字符串');
  }

  return cfg;
}
