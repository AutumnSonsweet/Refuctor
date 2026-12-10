// Refuctor: stands in for upstream src/i18n. Only scores are used, so issue messages stay as keys.
export function t(key: string, _params?: Record<string, string | number>): string {
  return key;
}
