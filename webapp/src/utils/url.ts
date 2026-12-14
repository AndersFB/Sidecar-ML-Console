/**
 * Only http(s) links from the answer become clickable: a mistyped address
 * can reach another service, and a `javascript:` URL there would run in the
 * console's origin, next to the stored token.
 */
export function isWebUrl(url: string | null | undefined): url is string {
  return typeof url === 'string' && /^https?:\/\//i.test(url);
}
