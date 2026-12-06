import { PublishError } from './errors.mjs';
import { onebotPost } from './publisher.mjs';
import { todayKey } from './state.mjs';

export const DIGEST_DELIVERY_MODULE = 'dsh-digest-delivery';
const PDF_MODULE = /^file:\/\/[A-Za-z0-9_~!$&'()*+,;=:@%./-]+$/;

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

function moduleSpecifier(env = process.env) {
  const specifier = env.DSH_DIGEST_DELIVERY_MODULE || DIGEST_DELIVERY_MODULE;
  if (specifier !== DIGEST_DELIVERY_MODULE && !PDF_MODULE.test(specifier)) {
    throw new PublishError('DSH_DIGEST_DELIVERY_MODULE 必须是 dsh-digest-delivery 或安全 file:/// URL');
  }
  return specifier;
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
  try {
    return await deliverDigest(digestFor(items, cfg), {
      mode: 'pdf',
      endpoint: 'http://127.0.0.1',
      token: cfg.onebotToken,
      groupId: cfg.groupId,
      timeoutMs: cfg.httpTimeoutMs,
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
