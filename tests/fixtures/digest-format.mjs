export function formatDigestText(digest) {
  return [
    digest.title,
    digest.source,
    digest.generatedAt,
    ...digest.items.flatMap((item) => [
      item.title, item.source, item.publishedAt, item.summary, item.url,
      ...Object.entries(item.extraFields || {}).flat(),
    ]),
  ].join('\n');
}
