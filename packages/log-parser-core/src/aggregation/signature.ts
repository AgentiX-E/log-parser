/**
 * Coarse structural signature for a raw line.
 *
 * When a template is available (the normal case — the parser produced one) the
 * aggregator uses it directly. This module exists for the case where aggregation
 * runs on lines that were never parsed: without *some* normalisation every line
 * is its own event type and the aggregation is useless.
 *
 * The replacement list is deliberately coarse and ordered. It is not a log
 * parser and must not be advertised as one: it only removes the tokens that are
 * provably per-instance (timestamps, ids, addresses, numbers, quoted payloads)
 * so that identical events collapse together.
 */

/** Ordered replacements; earlier patterns must not be shadowed by later ones. */
const VARIABLE_PATTERNS: readonly (readonly [RegExp, string])[] = [
  // ISO-8601 / syslog-style timestamps, with optional fractional part and zone.
  [/\b\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(?:[.,]\d+)?(?:Z|[+-]\d{2}:?\d{2})?\b/g, '<*>'],
  // Bare clock times and dates left over from other layouts.
  [/\b\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\b/g, '<*>'],
  [/\b\d{4}\/\d{2}\/\d{2}\b/g, '<*>'],
  // UUIDs before hex ids, because a UUID also matches the hex pattern.
  [/\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi, '<*>'],
  // IPv4 with optional port.
  [/\b(?:\d{1,3}\.){3}\d{1,3}(?::\d+)?\b/g, '<*>'],
  // Hex literals and long hex identifiers.
  [/\b0x[0-9a-f]+\b/gi, '<*>'],
  [/\b[0-9a-f]{16,}\b/gi, '<*>'],
  // Quoted payloads carry the message body, which varies per event.
  [/"[^"]*"/g, '<*>'],
  // Plain numbers, including decimals.
  [/\b\d+(?:\.\d+)?\b/g, '<*>'],
];

/**
 * Derive a coarse template from a raw log line.
 *
 * @example
 * deriveTemplate('2024-01-01T00:00:00Z INFO user 42 logged in from 10.0.0.1');
 * // '<*> INFO user <*> logged in from <*>'
 */
export function deriveTemplate(line: string): string {
  let result = line;
  for (const [pattern, replacement] of VARIABLE_PATTERNS) {
    // Global regexes keep `lastIndex` between calls; `String.replace` resets it,
    // but resetting explicitly makes the contract obvious.
    pattern.lastIndex = 0;
    result = result.replace(pattern, replacement);
  }

  result = result.replace(/\s+/g, ' ').trim();
  return result.length > 0 ? result : '<empty>';
}
