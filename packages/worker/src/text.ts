const MAX_TEXT = 80;

/** Removes control/format characters, collapses whitespace, truncates. */
export function sanitizeText(input: string, maxLen = MAX_TEXT): string {
  return input.replace(/[\p{C}]/gu, " ").replace(/\s+/g, " ").trim().slice(0, maxLen);
}

/**
 * Fills {userId}, {jobId} and {date} (UTC, YYYY-MM-DD) in a template, then sanitizes.
 * Unknown placeholders are left as plain text.
 */
export function renderTemplate(template: string, vars: { userId: string; jobId: string }, now = new Date()): string {
  const filled = template
    .replaceAll("{userId}", vars.userId)
    .replaceAll("{jobId}", vars.jobId.slice(0, 8))
    .replaceAll("{date}", now.toISOString().slice(0, 10));
  return sanitizeText(filled);
}
