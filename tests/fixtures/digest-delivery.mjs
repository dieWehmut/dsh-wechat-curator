import { formatDigestText } from './digest-format.mjs';

export async function deliverDigest(digest, options) {
  const pdf = Buffer.from(formatDigestText(digest));
  return options.transport({
    url: options.endpoint,
    action: 'upload_group_file',
    params: {
      group_id: options.groupId,
      file: pdf.toString('base64'),
      name: options.filename || `${digest.title}.pdf`,
    },
    headers: {},
    body: '',
    timeoutMs: options.timeoutMs,
    signal: undefined,
  });
}
