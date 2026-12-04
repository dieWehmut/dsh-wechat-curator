/**
 * @module dsh-wechat-digest
 * 插件入口：把抓取 → 精选 → 推送 串成一个可重入的 run 函数，并提供 Cordis apply。
 *
 * Cordis 用法（在 cordis.patch.yml 中）：
 *   plugins:
 *     dsh-wechat-digest:
 *       # 选项透传给 resolveConfig
 *
 * CLI 用法（保持向后兼容旧脚本）：
 *   node lib/index.mjs --dry-run [--force] [--no-llm] [--pick N]
 */

import { resolveConfig } from './config.mjs';
import { fetchAll } from './fetcher.mjs';
import { selectWithLlm, fallbackPick } from './selector.mjs';
import { publish } from './publisher.mjs';
import { readState, writeState, rollover, filterFresh, markSent, todayKey } from './state.mjs';
import { ConfigError, WechatDigestError } from './errors.mjs';

/** 重导出（方便测试与外部复用） */
export * from './errors.mjs';
export * from './config.mjs';
export * from './fetcher.mjs';
export * from './selector.mjs';
export * from './publisher.mjs';
export * from './state.mjs';

/**
 * @typedef {Object} RunOptions
 * @property {boolean} [dryRun] 只抓取+精选，不推送、不写状态
 * @property {boolean} [force] 忽略去重
 * @property {boolean} [noLlm] 不调 LLM，直接用前 N 篇
 * @property {number} [pickCount] 覆盖 pick 数
 * @property {Partial<import('./config.mjs').WechatDigestConfig>} [config] 显式配置覆盖
 * @property {Record<string,string|undefined>} [env] 环境变量覆盖（测试用）
 * @property {(level:'debug'|'info'|'warn'|'error', msg:string, extra?:Record<string,unknown>)=>void} [logger]
 * @property {string} [date] 显式指定日期（测试用）
 *
 * @typedef {Object} RunResult
 * @property {number} code 退出码：0=成功或无新文章；1=推送失败；2=抓取/解析异常；3=LLM 失败（已降级）
 * @property {number} fetched 抓到的文章总数
 * @property {number} fresh 去重后候选数
 * @property {number} picked 精选数
 * @property {boolean} llmFailed 是否走了降级
 * @property {boolean} pushed 是否真的发送了推送
 * @property {import('./selector.mjs').PickedArticle[]} items 精选文章（dry-run 时也有）
 */

/** 默认 logger：写到 stderr，结构化 */
const defaultLogger = (level, msg, extra) => {
  const suffix = extra ? ` ${JSON.stringify(extra)}` : '';
  // eslint-disable-next-line no-console
  console.error(`[wechat:${level}] ${msg}${suffix}`);
};

/**
 * 跑一次抓取 → 精选 → 推送流水线。
 * @param {RunOptions} [opts]
 * @returns {Promise<RunResult>}
 */
export async function run(opts = {}) {
  const log = opts.logger || defaultLogger;
  const day = opts.date ?? todayKey();

  /** @type {import('./config.mjs').WechatDigestConfig} */
  let cfg;
  try {
    cfg = resolveConfig(opts.config ?? {}, opts.env ?? process.env);
  } catch (e) {
    if (e instanceof ConfigError) {
      log('error', `配置错误：${e.message}`);
      return { code: 2, fetched: 0, fresh: 0, picked: 0, llmFailed: false, pushed: false, items: [] };
    }
    throw e;
  }
  if (opts.pickCount && Number.isInteger(opts.pickCount) && opts.pickCount > 0) {
    cfg.pickCount = opts.pickCount;
  }

  // 1) 抓取
  const { articles, failures } = await fetchAll(cfg.feeds, {
    rssBase: cfg.rssBase,
    httpTimeoutMs: cfg.httpTimeoutMs,
    textSliceLen: cfg.textSliceLen,
    onError: (feed, err) => log('warn', `抓取失败：${feed.name}`, { error: err.message }),
  });
  for (const f of cfg.feeds) {
    const ok = !failures.some((x) => x.feed === f);
    if (ok) {
      const n = articles.filter((a) => a.source === f.name).length;
      log('info', `${f.name} 抓到 ${n} 篇`);
    }
  }
  if (!articles.length) {
    log('error', '所有源都抓不到内容', { failures: failures.length });
    return { code: 2, fetched: 0, fresh: 0, picked: 0, llmFailed: false, pushed: false, items: [] };
  }

  // 2) 去重
  const prevState = readState(cfg.stateFile);
  const state = rollover(prevState, day);
  const fresh = filterFresh(articles, state, { force: !!opts.force });
  if (!fresh.length) {
    log('info', '没有新文章（今天已推送过）');
    return { code: 0, fetched: articles.length, fresh: 0, picked: 0, llmFailed: false, pushed: false, items: [] };
  }
  log('info', `候选 ${fresh.length} 篇（去重后）`);

  // 3) 精选
  /** @type {import('./selector.mjs').PickedArticle[]} */
  let picked;
  let llmFailed = false;
  if (opts.noLlm) {
    picked = fallbackPick(fresh, { pickCount: cfg.pickCount });
  } else {
    try {
      picked = await selectWithLlm(fresh.slice(0, cfg.candidateCap), cfg);
    } catch (e) {
      const err = /** @type {Error} */ (e);
      log('warn', `LLM 精选失败，降级为标题模式`, { error: err.message });
      picked = fallbackPick(fresh, { pickCount: cfg.pickCount });
      llmFailed = true;
    }
  }
  log('info', `精选 ${picked.length} 篇`);

  // 4) dry-run 提前返回
  if (opts.dryRun) {
    return {
      code: llmFailed ? 3 : 0,
      fetched: articles.length,
      fresh: fresh.length,
      picked: picked.length,
      llmFailed,
      pushed: false,
      items: picked,
    };
  }

  // 5) 推送
  try {
    await publish(picked, cfg);
  } catch (e) {
    const err = /** @type {Error} */ (e);
    log('error', `推送失败：${err.message}`);
    return {
      code: 1,
      fetched: articles.length,
      fresh: fresh.length,
      picked: picked.length,
      llmFailed,
      pushed: false,
      items: picked,
    };
  }

  // 6) 写状态
  if (!opts.force) {
    const next = markSent(state, picked);
    try {
      writeState(cfg.stateFile, next);
    } catch (e) {
      const err = /** @type {Error} */ (e);
      log('warn', `写状态失败（推送已成功）：${err.message}`);
    }
  }
  log('info', `已推送 ${picked.length} 篇到群 ${cfg.groupId}`);
  return {
    code: llmFailed ? 3 : 0,
    fetched: articles.length,
    fresh: fresh.length,
    picked: picked.length,
    llmFailed,
    pushed: true,
    items: picked,
  };
}

/**
 * Cordis 插件 apply。注册一个可选的 `wechat-digest` service 并暴露 run。
 * 不强依赖 Cordis：如果 ctx 没有 on/plugin 等方法则跳过。
 *
 * @param {any} ctx Cordis Context
 * @param {Partial<import('./config.mjs').WechatDigestConfig>} [options]
 */
export function apply(ctx, options = {}) {
  if (!ctx || typeof ctx.on !== 'function') return;
  const logger = (level, msg, extra) => {
    if (ctx.logger && typeof ctx.logger[level] === 'function') {
      ctx.logger[level](msg, extra ?? '');
    } else {
      defaultLogger(level, msg, extra);
    }
  };
  // 暴露 service
  ctx.set?.('wechatDigest', {
    run: (runOpts = {}) => run({ ...runOpts, config: { ...options, ...(runOpts.config || {}) }, logger }),
  });
  // 可选：通过 Cordis 事件触发
  ctx.on('wechat-digest/run', async (runOpts) => {
    return run({ ...runOpts, config: { ...options, ...(runOpts?.config || {}) }, logger });
  });
}

// ── CLI 入口（保持向后兼容）─────────────────────────────────────────
// 只在直接以 node 运行本文件时进入；被 import 时不执行。
const isMain = (() => {
  try {
    return process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href;
  } catch { return false; }
})();

if (isMain) {
  const args = process.argv.slice(2);
  const flags = new Set(args);
  const pickIdx = args.indexOf('--pick');
  const pickCount = pickIdx >= 0 ? Number(args[pickIdx + 1]) : undefined;
  run({
    dryRun: flags.has('--dry-run'),
    force: flags.has('--force'),
    noLlm: flags.has('--no-llm'),
    pickCount: Number.isFinite(pickCount) ? pickCount : undefined,
  }).then((r) => {
    if (flags.has('--dry-run')) {
      // 人类可读输出到 stdout
      // eslint-disable-next-line no-console
      console.log('===== DRY RUN =====');
      // eslint-disable-next-line no-console
      console.log(r.items.map((it, i) => `${i + 1}. 《${it.title}》\n来源：${it.source}\n${it.link}${it.reason ? `\n推荐理由：${it.reason}` : ''}${it.summary ? `\n内容摘要：${it.summary}` : ''}`).join('\n\n———\n\n'));
    }
    process.exit(r.code);
  }).catch((e) => {
    const err = e instanceof WechatDigestError ? e : new WechatDigestError('UNEXPECTED', String(e?.message || e));
    // eslint-disable-next-line no-console
    console.error(`[wechat:error] 未捕获异常：${err.message}`);
    process.exit(2);
  });
}
