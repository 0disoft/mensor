export const v2Media = 'application/vnd.typehtml.submission-v3+json';
export const v3Media = 'application/vnd.typehtml.submission-v4+json';
export const v3Result = 'typehtml-submission-result/4';

export const v2Protocol = {
  transport: 'typehtml-transport/2',
  route: '/_th/',
  media: v2Media,
  result: 'typehtml-submission-result/3',
} as const;

export const v3Protocol = {
  transport: 'typehtml-transport/3',
  route: '/_th/v3/',
  media: v3Media,
  result: v3Result,
} as const;

export const v4Protocol = {
  transport: 'typehtml-transport/4',
  route: '/_th/v4/',
  media: 'application/vnd.typehtml.submission-v5+json',
  result: 'typehtml-submission-result/5',
} as const;

export function protocolFor(source: object) {
  if ('protocol' in source && source.protocol === v4Protocol.transport) return v4Protocol;
  if (!('protocol' in source) || source.protocol === v2Protocol.transport) return v2Protocol;
  if (source.protocol === v3Protocol.transport) return v3Protocol;
  throw new TypeError('unsupported action protocol');
}

export function actionSuffix(protocol: typeof v2Protocol | typeof v3Protocol | typeof v4Protocol, id: string, digest: string) {
  return protocol.route + id + '/' + digest;
}
