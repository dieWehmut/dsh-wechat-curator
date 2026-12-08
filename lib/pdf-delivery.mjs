import { PublishError } from './errors.mjs';
import { onebotPost } from './publisher.mjs';
import { todayKey } from './state.mjs';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const DIGEST_DELIVERY_MODULE = 'dsh-digest-delivery';
const LOCAL_MODULE = /^\/(?:[^?#])+$/;

export function digestFor(items, cfg) {
  const generatedAt = new Date().toISOString();
  return {
    title: `${cfg.nodeName}（${cfg.date ?? todayKey()}）`,
    source: [...new Set(items.map((item) => item.source))].join('、'),
    generatedAt,
    items: items.map((item) => ({
      title: item.title,
      source: item.source,
      url: item.link,
      publishedAt: item.pubDate,
      summary: item.summary || item.reason || '',
      ...(item.reason ? { extraFields: { 推荐理由: item.reason } } : {}),
    })),
  };
}

function hasControlCharacter(value) {
  return [...value].some((character) => {
    const code = character.charCodeAt(0);
    return code <= 0x1f || code === 0x7f;
  });
}

function moduleSpecifier(env = process.env) {
  const specifier = env.DSH_DIGEST_DELIVERY_MODULE || env.WECHAT_TEST_DELIVERY_MODULE || DIGEST_DELIVERY_MODULE;
  if (specifier === DIGEST_DELIVERY_MODULE) return specifier;
  if (/^file:/i.test(specifier)) {
    try {
      if (hasControlCharacter(specifier) || /[?#]/.test(specifier)) throw new Error('Unsafe file URL');
      const url = new URL(specifier);
      if (url.protocol !== 'file:' || url.username || url.password || url.port || url.search || url.hash) throw new Error('Unsafe file URL');
      const filename = fileURLToPath(url);
      if (hasControlCharacter(filename)) throw new Error('Unsafe file URL');
      return pathToFileURL(filename).href;
    } catch {
      throw new PublishError('DSH_DIGEST_DELIVERY_MODULE 必须是 dsh-digest-delivery、安全 file:/// URL 或本地绝对路径');
    }
  }
  if (LOCAL_MODULE.test(specifier) && !hasControlCharacter(specifier)) return pathToFileURL(specifier).href;
  throw new PublishError('DSH_DIGEST_DELIVERY_MODULE 必须是 dsh-digest-delivery、安全 file:/// URL 或本地绝对路径');
}

async function loadDelivery(env) {
  try {
    const shared = await import(moduleSpecifier(env));
    if (typeof shared.deliverDigest !== 'function') throw new Error('缺少 deliverDigest 导出');
    return shared.deliverDigest;
  } catch (error) {
    if (error instanceof PublishError) throw error;
    throw new PublishError('PDF 投递需要可用的 dsh-digest-delivery 共享包；默认 text 投递不需要此依赖', { cause: error });
  }
}

export async function publishPdf(items, cfg) {
  const deliverDigest = await loadDelivery(cfg.env);
  const token = cfg.onebotToken;
  if (typeof token !== 'string' || token.length === 0) {
    throw new PublishError('PDF 投递需要 OneBot 访问令牌：请设置 WECHAT_ONEBOT_TOKEN（共享包拒绝空令牌）', {
      details: { reason: 'MISSING_ONEBOT_TOKEN', field: 'onebotToken', env: 'WECHAT_ONEBOT_TOKEN' },
    });
  }
  try {
    return await deliverDigest(digestFor(items, cfg), {
      mode: 'pdf',
      endpoint: 'http://127.0.0.1',
      token,
      groupId: cfg.groupId,
      timeoutMs: cfg.httpTimeoutMs,
      maxAttempts: 1,
      filename: cfg.delivery?.filename,
      fontPath: cfg.delivery?.fontPath,
      transport: async (request) => {
        const payload = await onebotPost({
          baseUrl: cfg.onebotUrl,
          token: cfg.onebotToken,
          timeoutMs: cfg.httpTimeoutMs,
          sendEnabled: cfg.sendEnabled,
          signal: cfg.signal,
        }, request.action, request.params);
        return new Response(JSON.stringify(payload), { status: 200, headers: { 'Content-Type': 'application/json' } });
      },
    });
  } catch (error) {
    if (error instanceof PublishError) throw error;
    throw new PublishError('PDF 未确认投递成功（未自动重试）', { cause: error });
  }
}
