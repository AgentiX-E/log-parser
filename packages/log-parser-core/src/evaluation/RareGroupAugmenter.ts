/**
 * Rule-based template-preserving augmentation for rare log groups.
 *
 * TRAIL/TAILOR (arXiv 2609.25261) shows that a group with fewer than five instances
 * gives template inference too little evidence to tell a static token from a variable.
 * Its remedy is to synthesise more messages that keep the template and vary only the
 * values. The paper calls an LLM to invent same-category values; that costs tokens.
 *
 * This module is the zero-token form. It derives alternatives with deterministic rules
 * from the values actually observed, so a caller can enrich a rare group without any
 * model call. It is deliberately conservative:
 *
 * - only four value categories are recognised, and only three can be varied;
 * - a derived value always keeps its category and its rendered width;
 * - exactly one value is changed per synthetic line, so the surrounding template is
 *   provably preserved (the literal frame is byte-identical to the source line);
 * - output is deterministic and duplicate-free, which makes a run auditable.
 *
 * The augmenter is a pure function of its input. It neither parses nor scores: the
 * caller decides which groups are rare (see `partitionByRarity`) and whether to feed
 * the extra lines to a batch template-inference step. On a per-line engine such as
 * Drain there is no candidate pool to enrich, so wiring is opt-in and off by default.
 */
export type SemanticCategory = 'number' | 'ip' | 'hex' | 'identifier';

const NUMBER = /^\d+$/;
const IP = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;
const HEX = /^(0x)([0-9a-fA-F]+)$/;
const IDENTIFIER = /^[A-Za-z][A-Za-z0-9._:-]*$/;
const DIGIT = /\d/;

/** The category of a token a rule could safely treat as a value, or null if none. */
export function semanticCategoryOf(token: string): SemanticCategory | null {
  if (NUMBER.test(token)) return 'number';
  if (IP.test(token)) return 'ip';
  if (HEX.test(token)) return 'hex';
  if (IDENTIFIER.test(token) && DIGIT.test(token)) return 'identifier';
  return null;
}

function pad(value: number, width: number): string {
  return String(value).padStart(width, '0');
}

/**
 * Derive `count` distinct same-category alternatives for one value.
 *
 * Returns an empty array for a category with no safe rule (notably `identifier`),
 * or when a value cannot be advanced without changing its shape.
 */
export function deriveValueVariants(
  token: string,
  category: SemanticCategory,
  count: number,
): string[] {
  if (count <= 0) return [];
  const out: string[] = [];

  if (category === 'number') {
    const base = Number(token);
    if (!Number.isSafeInteger(base)) return [];
    for (let i = 1; i <= count; i += 1) out.push(pad(base + i, token.length));
    return out;
  }

  if (category === 'ip') {
    const m = IP.exec(token);
    if (m === null) return [];
    const octets = [Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4])];
    if (octets.some((o) => o > 255)) return [];
    for (let i = 1; i <= count; i += 1) {
      const next = [...octets];
      let carry = i;
      for (let p = 3; p >= 0 && carry > 0; p -= 1) {
        const sum = next[p]! + carry;
        next[p] = sum % 256;
        carry = Math.floor(sum / 256);
      }
      if (carry > 0) break; // overflowed the address space; stop rather than wrap
      out.push(next.join('.'));
    }
    return out;
  }

  if (category === 'hex') {
    const m = HEX.exec(token);
    if (m === null) return [];
    const prefix = m[1]!;
    const digits = m[2]!;
    const width = digits.length;
    const base = Number.parseInt(digits, 16);
    if (!Number.isSafeInteger(base)) return [];
    const max = 16 ** width;
    for (let i = 1; i <= count; i += 1) {
      const value = (base + i) % max;
      out.push(prefix + value.toString(16).padStart(width, '0'));
    }
    return out;
  }

  // 'identifier' has no safe deterministic rule: its digits may be semantic.
  return [];
}

/**
 * Locate one safely variable value inside a token, keeping its surrounding frame.
 *
 * Real values are rarely a whole whitespace token: a number carries a closing `)`,
 * an IP carries `:port`, a hex id sits inside brackets. Returning the offset lets the
 * augmenter change only the value and leave every frame character byte-identical.
 */
interface ValueInToken {
  readonly start: number;
  readonly end: number;
  readonly value: string;
  readonly category: SemanticCategory;
}

function findAllValues(line: string): ValueInToken[] {
  const found: ValueInToken[] = [];
  const claim = (m: RegExpExecArray, value: string, category: SemanticCategory): void => {
    const start = m.index + m[0].indexOf(value);
    found.push({ start, end: start + value.length, value, category });
  };

  // IP with an optional :port — the port is a frame, not part of the IP value.
  // The regex guarantees a four-octet value; the optional :port is left as frame.
  const ipRe = /\d{1,3}\.\d{1,3}\.\d{1,3}\.\d{1,3}(?::\d+)?/g;
  for (const m of line.matchAll(ipRe)) claim(m, m[0].split(':')[0]!, 'ip');
  // Hex id, possibly framed by brackets or punctuation.
  for (const m of line.matchAll(/0x[0-9a-fA-F]+/g)) claim(m, m[0], 'hex');
  // Standalone digit runs not already covered by an IP or hex value. A digit run
  // touching a word character or a dot is part of an identifier or a version
  // (hadoop-metrics2, HttpServer3), i.e. a semantic constant — never a value to vary.
  // The lookarounds also exclude the digits inside the IPs and hex ids claimed above.
  for (const m of line.matchAll(/(?<![A-Za-z0-9_.])(\d+)(?![A-Za-z0-9_.])/g)) {
    claim(m, m[1]!, 'number');
  }

  return found.sort((a, b) => a.start - b.start);
}

/** Options for {@link augmentRareGroup}. */
export interface AugmentOptions {
  /** Alternatives derived per variable value. Default 2. */
  readonly variantsPerSample?: number;
  /** Hard cap on the returned line count, to bound downstream cost. Default 32. */
  readonly maxSamples?: number;
}

/**
 * Enrich a rare group with template-preserving synthetic lines.
 *
 * For each source line and each safely variable token, one alternative is substituted
 * at a time; every other token — including the variable tokens of other positions —
 * stays byte-identical. The result always contains the original lines first.
 */
export function augmentRareGroup(
  samples: readonly string[],
  options: AugmentOptions = {},
): string[] {
  const perValue = options.variantsPerSample ?? 2;
  const cap = options.maxSamples ?? 32;
  const result: string[] = [];
  const seen = new Set<string>();

  const add = (line: string): boolean => {
    if (seen.has(line)) return false;
    seen.add(line);
    result.push(line);
    return true;
  };

  // The cap is a hard bound on the returned line count, including the originals.
  for (const line of samples) {
    if (result.length >= cap) break;
    add(line);
  }

  for (const line of samples) {
    if (result.length >= cap) break;
    // One variable position per synthetic line: find each value in turn, substitute
    // its alternatives, and leave every other character byte-identical.
    const matches = findAllValues(line);
    for (const match of matches) {
      if (result.length >= cap) break;
      const variants = deriveValueVariants(match.value, match.category, perValue);
      for (const variant of variants) {
        if (result.length >= cap) break;
        add(line.slice(0, match.start) + variant + line.slice(match.end));
      }
    }
  }

  return result;
}
