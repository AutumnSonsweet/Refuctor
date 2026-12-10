/** What a transform threw: its stack, which starts with its message, or the message alone. */
export function thrown(error: unknown): string {
  if (!(error instanceof Error)) return String(error);
  return error.stack?.includes(error.message) ? error.stack : `${error.name}: ${error.message}`;
}
