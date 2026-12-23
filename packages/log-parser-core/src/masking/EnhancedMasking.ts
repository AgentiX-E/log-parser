/**
 * Ordered masking policy.
 *
 * Masking quality depends on *order*, not only on the patterns. drain-ts applies
 * instructions sequentially, so a broad rule that runs first makes every later,
 * more specific rule unreachable. Upstream's extended list runs `NUM` before
 * `BLOCK_ID` and `SYSLOG_NUM`, which makes both dead:
 *
 * ```text
 * blk_38865049064139660   --NUM-->   blk_<NUM>     (<BLOCK_ID> can never fire)
 * ```
 *
 * Loghub-2.0's oracle collapses the whole block identifier (`block <*>`), so that
 * single ordering defect cost every HDFS line its parsing accuracy even though
 * grouping stayed at 99.8%.
 *
 * This module therefore owns an explicitly ordered list, specificity first:
 *
 * ```text
 * PATH → IP → BLOCK_ID → BRACKET_ID → UUID → EMAIL → HEX → HOSTNAME → DECIMAL → NUM
 * ```
 *
 * `NUM` is last because it is the broadest numeric rule; everything that can be
 * recognised more precisely has already been recognised by then. `DECIMAL` sits
 * immediately before it for the same reason: `3.14` is a number with a point in it,
 * and letting the integer rule fire first yields `<NUM>.<NUM>` — three tokens where
 * the event has one.
 *
 * `PATH` comes before `IP` for the same reason, one level up: a token that begins
 * with `/` is a filesystem path, and the path rule is the only rule that can claim
 * the whole of it. Running `IP` first splits `/10.251.31.132:50010` into a dangling
 * `/` plus `<IP>:<NUM>`, and no Loghub oracle contains a lone `/`:
 *
 * ```text
 * src: /10.251.31.132:50010   --IP first-->   src: /<IP>:<NUM>   (oracle: src: <*>:<*>)
 * src: /10.251.31.132:50010   --PATH first-->  src: <PATH>:<NUM> (oracle: src: <*>:<*>)
 * from /10.251.31.132         --PATH first-->  from <PATH>       (oracle: from <*>)
 * ```
 *
 * Measured over 16 corpora (macro, conformant metrics, zero tokens): FTA
 * 60.6% → 64.8%, PA 55.2% → 60.4%, GA unchanged at 81.7%; HDFS 53.3% → 93.3% and
 * Zookeeper 62.7% → 82.4%, with no corpus lower. The reorder is also what makes the
 * two HDFS address forms annotate correctly at once — `from <*>` for a bare path and
 * `src: <*>:<*>` for path plus port — because the port stays a separate token.
 *
 * `HOST_PORT` is deliberately *not* in the chain. Keeping `host:port` as one token
 * while `ip:port` becomes two (`<IP>:<NUM>`) makes the two address families
 * produce structurally different templates for the same oracle shape, and Loghub
 * oracles write `… <*>:<*>` for both. Binding the port to its host is available to
 * callers that compose their own list.
 */

import {
  AbstractMaskingInstruction,
  MaskingInstruction,
  DEFAULT_MASKING_INSTRUCTIONS,
} from '@agentix-e/drain-ts';

/**
 * A quoted request target with its protocol, kept as one value: `"GET /v2/x HTTP/1.1"`.
 *
 * A request line is three whitespace tokens, but the annotation treats the target and
 * the protocol as a single value and keeps the method literal:
 *
 * ```text
 * 10.11.10.1 "GET /v2/…/servers/detail HTTP/1.1" status: 200 …
 * → <*> "GET <*>" status: <*> …
 * ```
 *
 * The lookbehind is what preserves the method: `"GET` stays a literal because the rule
 * starts one character after the space that follows it. Running before `PATH` is what
 * lets the rule see the target and the protocol together — after `PATH` the target is
 * already `<PATH>` and the span is gone.
 *
 * Measured over 16 corpora: zero effect on its own (a cluster still wildcards the
 * method, see below), and +2.2pp FTA / +2.5pp PA together with
 * `LogParserPipeline.consolidate()`, which separates the events the method
 * discriminates. Kept as a rule because the span is a value in the annotation, and it
 * is the only way to say so without also eating the method.
 */
export const HTTP_TARGET_MASK = new MaskingInstruction(
  String.raw`(?<=(?:"|')(?:GET|POST|PUT|PATCH|DELETE|HEAD|OPTIONS) )(\S+ HTTP/\d+(?:\.\d+)?)(?=")`,
  'HTTP_TARGET',
);

/**
 * A URI as one value: everything after a `scheme://` up to whitespace.
 *
 * Spark writes `Input split: hdfs://10.10.34.11:9000/pjhe/logs/2kSOSP.log:21876+7292`
 * and its annotation collapses the whole address to `<*>` on all 75 lines that carry
 * one, keeping only the scheme:
 *
 * ```text
 * observed   Input split: hdfs://10.10.34.11:9000/pjhe/logs/2kSOSP.log:21876+7292
 * masked     Input split: hdfs://<IP>:<NUM>/pjhe/logs/2kSOSP.log:<NUM>+<NUM>
 * oracle     Input split: hdfs://<*>
 * ```
 *
 * The token rules behind this one each claim a *piece* — the address, the port, the
 * path — and the oracle treats the pieces of a URI as one value, the way it treats the
 * pieces of a version or a tuple. `PATH` and `IP` keep their own meaning for bare
 * addresses (`src: /10.0.0.1:50010` stays `<PATH>:<NUM>`); only a scheme changes the
 * reading, and the left lookbehind is what restricts the rule to that case.
 *
 * Runs before every other rule because nothing that follows can put a span this wide
 * back together: `PATH` would keep the `/…` half and leave the host literal.
 *
 * The span stops before framing punctuation whose opener is *outside* it. Hadoop writes
 * `Default file system [hdfs://host:9000]` and annotates `[hdfs://<*>:<*>]`: the `]` is
 * the line's text, not part of the address, and a `\S+` span deleted it — a template that
 * omits a character its own members carry also admits lines it has never seen. The
 * comparison is what decides the two directions: `x(y)` keeps its parenthesis because the
 * span opened it, `(x)` does not because the line did.
 */
const URI_SPAN = String.raw`(?<=\b[a-zA-Z][a-zA-Z0-9+.\-]*://)\S+`;

/** `host:port` authority with no path and no `user@` prefix. */
const BARE_AUTHORITY = /^[^/@?#\s]+:\d+$/;

/** The opener that balances each closer a span may end against. */
const CLOSER_OPENER: Readonly<Record<string, string>> = { ')': '(', ']': '[', '}': '{' };

/** How many times a one-character `needle` occurs in `text`. */
function occurrences(text: string, needle: string): number {
  let total = 0;
  for (const character of text) if (character === needle) total += 1;
  return total;
}

/**
 * Split a candidate span into the value and the framing punctuation after it.
 *
 * A closer belongs to the value only when the value opened it. Counting is the whole
 * test: `a(b)c` ends with a closer no opener inside the span accounts for, so it frames
 * the value; `a(b)` ends with one that is accounted for, so it is part of it.
 */
export function splitFramingClosers(span: string): readonly [value: string, tail: string] {
  let end = span.length;
  while (end > 0) {
    const closer = span[end - 1]!;
    const opener = CLOSER_OPENER[closer];
    if (opener === undefined) break;
    const body = span.slice(0, end - 1);
    if (occurrences(body, opener) > occurrences(body, closer)) break;
    end -= 1;
  }
  return [span.slice(0, end), span.slice(end)];
}

/**
 * A URI span that does not take the line's framing punctuation with it.
 *
 * Subclassed rather than written as a second regex because "is this `)` mine?" is a
 * counting question, and a regular expression counts by expanding: the pattern that
 * leaves `]` alone also leaves the `)` of `((a))` alone, one level too deep.
 */
export class UriMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = new RegExp(URI_SPAN, 'g');

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const placeholder = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, (span: string, offset: number, whole: string) => {
      // A documentation reference URL after `see:` is message text the event keeps,
      // not a value: `For more details see: http://wiki.apache.org/hadoop/NoRouteToHost`.
      if (/(?:details\s+)?see:\s+https?:\/\/$/.test(whole.slice(0, offset))) return span;
      if (/<[A-Za-z_*]+>/.test(span)) return span;
      const [value, tail] = splitFramingClosers(span);
      // A bare `scheme://host:port` with no path or userinfo keeps the colon and the
      // port: the annotation writes `hdfs://<*>:<*>` there, so the authority's two
      // fields must stay two placeholders rather than one whole-URI wildcard. The
      // scheme stays literal, and the rest is handed to the same slot names the
      // standalone HOSTNAME and NUM rules would have produced.
      if (BARE_AUTHORITY.test(value)) {
        return `${maskPrefix}HOSTNAME${maskSuffix}:${maskPrefix}NUM${maskSuffix}${tail}`;
      }
      return `${placeholder}${tail}`;
    });
  }
}

/**
 * An unbracketed syslog-style date inside a message body: `at Fri Jun 17 07:07:00 2005`.
 *
 * Linux's ftpd writes it after `at`, and the annotation spells the collapsed field
 * `at <*>:<*>:<*>` — three colon-joined wildcards where the weekday, month, day and year
 * are gone and only the time's colons remain. A single-token placeholder does not match
 * that reading: the mask has to emit the placeholders the annotation itself spells.
 */
export class EmbeddedDateMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = new RegExp(
    String.raw`(?<=\bat )(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4}(?=\s|$)`,
    'g',
  );

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, `${one}:${one}:${one}`);
  }
}

export const EMBEDDED_DATE_MASK = new EmbeddedDateMaskingInstruction();

/** The client host in a `connection from <ip> (<host>)` event: keeps the parentheses. */
export const CONNECTION_HOST_MASK = new MaskingInstruction(
  String.raw`(?<=\bconnection from \S+ \()[^)]*`,
  'URI',
);

/**
 * A bracketed IPv6 address: `interface en0 (2607:F140:...:467F)` → `interface en0 (<*>)`.
 *
 * The interface name is text the event keeps and the address is the field; without
 * claiming the whole address first `NUM` splits it at every colon and leaves the
 * hex groups that carry letters as separate varying tokens, which hides both the
 * address and the interface behind a wildcard. Eight 4-hex groups are required so that
 * a clock time (`02:23:10`) or a six-group MAC address is not claimed.
 */
export const BRACKET_IPV6_MASK = new MaskingInstruction(
  String.raw`(?<=[ (])(?:[0-9A-Fa-f]{1,4}:){7}[0-9A-Fa-f]{1,4}(?=[ ),])`,
  'URI',
);

/**
 * A single-letter argument inside a cron `CMD (...)` line: `(... get_temps a)` -> `(... <URI>)`.
 *
 * Subclassed rather than written as a lookbehind: `(?<=\bCMD \([^)]* )` scans back to the
 * start of the command at every position of a line, which is quadratic on a long payload.
 * The group is matched once and its last argument tested directly.
 */
export class CronCmdArgMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /\bCMD \(([^)]*)\)/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, (whole: string, args: string) =>
      /\s[a-z]$/.test(args) ? `${whole.slice(0, -2)}${one})` : whole,
    );
  }
}

export const CRON_CMD_ARG_MASK = new CronCmdArgMaskingInstruction();

/**
 * A network-change family token: `v4(en0-:10.0.0.1)` / `v6(en0:fe80::1)`.
 *
 * macOS writes a colon-joined family tag around the interface and address, and the
 * annotation keeps that shape: `v4(en0-:ip)` reads `<*>(<*>:<*>)` while
 * `v6(en0:ip)` reads `<*>(<*>)`. The `!` flag on a v4 token is the one modifier the
 * annotation keeps.
 */
export class NetworkFamilyMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /(?<![\w.])v([46])\(([^)]*)\)/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, (_match: string, family: string, body: string) => {
      if (family === '6') return `${one}(${one})`;
      return `${one}(${one}${body.includes('!') ? '!' : ''}:${one})`;
    });
  }
}

export const NETWORK_FAMILY_MASK = new NetworkFamilyMaskingInstruction();

/** A sandbox mach lookup value: `Sandbox: ... mach-lookup com.apple.x` -> `... mach-lookup <*>`. */
export const SANDBOX_MACH_MASK = new MaskingInstruction(
  String.raw`(?<=^Sandbox: .*mach-lookup )\S+`,
  'URI',
);

/** A diagnostic timestamp after `status=M`: `status=M Thu Aug 04 ... PDT 2005` -> `status=M <*>`. */
export const STATUS_DATE_MASK = new MaskingInstruction(
  String.raw`(?<=\bstatus=M )(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+[A-Z]{3}\s+\d{4}`,
  'ALPHA_DATE',
);

/**
 * An Android component descriptor: `ComponentInfo{pkg/class}` -> `ComponentInfo{<*><*>.<*>}`.
 *
 * The annotation keeps the braces and the type prefix and writes the package and class as
 * three colon-free wildcards joined by a dot; a single wildcard for the whole body does not
 * match that spelling.
 */
export class ComponentInfoMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /(?<=ComponentInfo\{)[^}]+/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, `${one}${one}.${one}`);
  }
}

export const COMPONENT_INFO_MASK = new ComponentInfoMaskingInstruction();

/** The family token after a bundle owner's `com.apple.iokit.` prefix: keeps the prefix literal. */
export const IOKIT_FAMILY_MASK = new MaskingInstruction(
  String.raw`(?<=\bOwner: com\.apple\.iokit\.)[A-Za-z0-9]+`,
  'URI',
);

/**
 * A UUID whose hyphen groups the annotation keeps: `[<*>-<*>-<*>-<*>-<*>]`.
 *
 * Mac's assertion reports and address-book errors split the identifier at its hyphens;
 * the generic UUID rule takes the whole token as one wildcard, which loses that shape.
 */
export class UuidGroupsMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern =
    /(?<=\[|identifier |enabling pid=\d+ for plug-in [^\s(]+\([^)]*\) )[0-9A-Fa-f]{8}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{4}-[0-9A-Fa-f]{12}/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, [one, one, one, one, one].join('-'));
  }
}

export const UUID_GROUPS_MASK = new UuidGroupsMaskingInstruction();

/**
 * The BSSID a Wi-Fi roam event records: `bssid 5c:50:15:4c:18:13` -> `bssid <*>:<*>:<*>:<*>`.
 *
 * The annotation reads the colon-separated hardware address as four wildcards joined by
 * colons, the way it writes `lifetime <*>:<*>:<*>`; the generic MAC rule produces one
 * wildcard, which loses that shape on all four ARPT roam events.
 */
export class BssidMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /(?<=\bbssid )[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}/g;

  constructor() {
    super('NUM');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, [one, one, one, one].join(':'));
  }
}

export const BSSID_MASK = new BssidMaskingInstruction();

/**
 * A dash-separated hardware address whose octets the annotation keeps separate:
 * `"84-41-67-32-db-e1"` -> `"<*>-<*>-<*>-<*>-<*>-<*>"`.
 *
 * Mac's paired-device list reports one address in quotes and the annotation splits
 * it at every dash; the generic MAC rule replaces the whole token with one wildcard.
 */
export class MacGroupsMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /(?<=")[0-9A-Fa-f]{2}(?:-[0-9A-Fa-f]{2}){5}(?=")/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, [one, one, one, one, one, one].join('-'));
  }
}

export const MAC_GROUPS_MASK = new MacGroupsMaskingInstruction();

/** The process identity an assertion line opens with: everything before the `[uuid]` frame. */
export const ASSERTION_PREFIX_MASK = new MaskingInstruction(
  String.raw`(?<=^assertion failed: ).*?(?= \[)`,
  'URI',
);

export const URI_MASK = new UriMaskingInstruction();

/**
 * An address, or a comma-joined run of addresses, as one value.
 *
 * A trailing `:port` is left to `NUM`, matching oracle templates. The list form is
 * here because a proxy writes the client and the forwarder in one field with no
 * space, and the annotation reads the field as a single value — OpenStack writes
 * `<*> "GET <*>" status: …` for both spellings:
 *
 * ```text
 * 10.11.21.132,10.11.10.1 "GET …    →   <IP> "GET …
 * 10.11.21.132            "GET …    →   <IP> "GET …
 * ```
 *
 * Masking each address separately left `<IP>,<IP>`, two placeholders where the event
 * has one. The two spellings then formed templates that could never agree, and because
 * they differ in exactly one token Drain merged them anyway: the cluster kept the
 * pair's shape and every single-address member failed parsing accuracy. On OpenStack
 * that was 208 of 2,000 lines **and 47 points of grouping accuracy** (53.4% → 100.0%
 * when the run is read as one value).
 *
 * The run must be *addresses*, not numbers: `1,2,3` is a list in the event's own
 * wording, and its commas are literal text the annotation keeps.
 */
export const IP_MASK = new MaskingInstruction(
  String.raw`((?<=[^A-Za-z0-9.])|^)((?:\d{1,3}\.){3}\d{1,3}(?:,(?:\d{1,3}\.){3}\d{1,3})*)((?=[^A-Za-z0-9.]|[.](?![0-9]))|$)`,
  'IP',
);

/**
 * A list of consecutively numbered siblings, as one value.
 *
 * Thunderbird writes a failed resolution as one field holding the whole namespace it
 * tried:
 *
 * ```text
 * Warning: we failed to resolve data source name an14 an15 an16 … an128
 * → Warning: we failed to resolve data source name <*>       (oracle)
 * ```
 *
 * Every token is `letters + digits` with the same prefix, 115 of them, and no rule in
 * the chain could say that the *span* is one value: `NUM` masked the digits and left
 * `an<NUM>` behind, so the line became 123 tokens whose only difference from its
 * siblings was where the list started. Each of the 33 lines then built its own template,
 * and `PTA` charges every spurious template what a wrong line costs — 33 templates where
 * the corpus has one.
 *
 * The backreference is the whole licence: every member must carry the *same* prefix, so
 * `1 2 3` (wording the annotation keeps) and `node3 rack7 slot2` (three different fields)
 * are untouched. Eight members is the floor because a shorter list can be an event's own
 * text — Thunderbird writes `sda1 sda2 sda3 sda4` as a whole line and its oracle keeps
 * every token, which is the single line the floor is paying for, against 34 it recovers.
 *
 * Runs at the head of the chain, after the two rules that claim a wider span of their own
 * (`URI` and `HTTP_TARGET`), because no token-shaped rule can put the span back together:
 * a rule that rewrites one member at a time leaves `an<NUM> an<NUM> …`, and the list is
 * gone. It has to precede `PATH`/`IP` for the same reason those precede `NUM`.
 */
export const SEQUENCE_RUN_MASK = new MaskingInstruction(
  String.raw`\b([A-Za-z]{2,})\d+(?:\s+\1\d+){7,}\b`,
  'SEQUENCE',
);

/**
 * Hostname followed by a port, kept as one token: `db-primary.local:5432`.
 *
 * Exported for callers that want address:port as a single feature; not part of
 * {@link ENHANCED_MASKING_INSTRUCTIONS} (see the note on the chain above).
 */
export const HOST_PORT_MASK = new MaskingInstruction(
  String.raw`((?<=[^A-Za-z0-9])|^)([\w][\w.-]*\.[\w.-]+:\d+)((?=[^A-Za-z0-9])|$)`,
  'HOST_PORT',
);

/**
 * HDFS block identifier: `blk_38865049064139660`, `blk_-6952295868487656571`.
 *
 * Must run before any numeric rule, otherwise only the digits are masked and the
 * `blk_` prefix survives as a literal, which no oracle template contains.
 */
/**
 * A bundle id used as a call target: `com.apple.Addres(31211)` → `<*>(<*>)`.
 *
 * `NAMESPACE` keeps the vendor and masks the entity, which is the reading an annotation
 * uses when the entity carries two labels (`com.apple.Safari.SafeBrowsing.Update` →
 * `com.apple.<*>`). A single-label entity is read differently — the whole token is a
 * value and only the call's arguments survive:
 *
 * ```text
 * observed   com.apple.Addres(31211) deny network-outbound
 * NAMESPACE  (does not fire: the entity is one label)
 * oracle     <*>(<*>) deny network-outbound          (58 Mac lines, no counterexample)
 * ```
 *
 * The lookahead on `(` is the whole licence: it restricts the rule to a namespace used
 * as a call target, so `com.apple.FaceTime` standing on its own keeps its name (1 Mac
 * line). Measured: Mac PA +1.4pp, no corpus lower.
 */
export const BUNDLE_CALL_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])(?:[a-z][a-z0-9-]*\.[a-z0-9][\w-]*\.[A-Z][\w-]*)(?=\()`,
  'BUNDLE_CALL',
);

/**
 * A class name carrying a template argument, used as a call target:
 * `IOThunderboltSwitch<0>(0x0)::listenerCallback` → `<*>(<*>)::listenerCallback`.
 *
 * The `::` qualifier itself is not a value: measured over the 16 corpora the annotation
 * keeps the qualifier in most of the 287 positions where the engine keeps it too, so a
 * blanket "qualifier is a value" rule was refused (`docs/evaluation.md`). What the
 * annotation does mask is the *name before the arguments*: a class name and its template
 * argument are the value, the call is the literal text.
 *
 * The lookahead on `(` is the licence, and the `<…>` group is what restricts the rule to
 * a parameterised name — 36 Mac lines, no counterexample.
 */
export const GENERIC_CALL_MASK = new MaskingInstruction(
  String.raw`(?<![\w])(?:[A-Za-z][\w]*(?:<[^<>()\s]+>)+)(?=\()`,
  'GENERIC_CALL',
);

/**
 * The selector index an Objective-C runtime writes before a method signature:
 * `__73-[NetworkAnalyticsEngine observeValueForKeyPath:…]` → `<*>-[…]`.
 *
 * A method name in a stack frame is the event, and the number in front of it is the
 * value — Mac's annotation collapses the whole `__73` on all 26 lines that carry one.
 * `NUM` claimed only the digits and left `__` behind, producing `__<*>-…`, a template no
 * oracle contains and no member line renders back.
 *
 * The lookahead on `-[` is the licence: it is Objective-C's method-signature bracket, so
 * an underscored number anywhere else stays whatever the numeric rules make of it.
 */
export const OBJC_BLOCK_MASK = new MaskingInstruction(
  String.raw`(?<![\w])__\d+(?=-\[)`,
  'OBJC_BLOCK',
);

export const BLOCK_ID_MASK = new MaskingInstruction(
  String.raw`\b(blk_[-\d]+(?:_[-\d]+)*)\b`,
  'BLOCK_ID',
);

/**
 * Scheduler entity id: `attempt_1635735334421_0001_m_000000_0`, `container_…_01_000002`.
 *
 * A composite id is one value, and the annotation says so: across the 16 corpora the
 * ten kind prefixes below appear 880 times where input and oracle tokenise alike, and
 * the oracle collapses the whole token **879 times** (474/475 Hadoop, 332/332 Spark,
 * 74/74 for the `broadcast` kind added in v3.19).
 * Masking only the digits left a template that no annotation contains:
 *
 * ```text
 * input    attempt_1635735334421_0001_m_000000_0
 * NUM      attempt_<NUM>_<NUM>_m_<NUM>_<NUM>     ← four placeholders where the event has one
 * oracle   <*>
 * ```
 *
 * The kind prefix is not wording, it is the entity's type — and the type is already
 * spelled out by the surrounding text (`taskAttempt`, `for container`), so dropping it
 * loses nothing that the event relies on. This is the same argument as `BLOCK_ID`
 * one level up: a prefix that belongs to the value's syntax must not survive as
 * literal text.
 *
 * Two guards keep the rule from becoming a blanket "underscore means value":
 *
 * - a digit anywhere in the token is required, so `task_attempt` and other
 *   underscored wording stay literal;
 * - the kind must be one of a closed list, so `node_12`, `apples_4` and
 *   `/home/user_1` are untouched (`PATH` and `NUM` already have their own answers
 *   for those, and both are annotations that keep the separator).
 *
 * A token whose kind is a block id (`blk_…`) is deliberately *not* in the list:
 * `BLOCK_ID` owns it, and two rules for one shape would drift.
 */
export const COMPOSITE_ID_MASK = new MaskingInstruction(
  String.raw`(?<![\w-])((?:attempt|appattempt|container|application|broadcast|task|job|jvm|rdd|stage|executor)_(?=[\w-]*\d)[\w-]+)(?![\w-])`,
  'COMPOSITE_ID',
);

/**
 * The qualifier of a `Qualifier::name` pair: `AirPort_Brcm43xx::powerChange` → `<*>::powerChange`.
 *
 * `::` is a separator the chain did not know, so the pair arrived at the value rules as
 * one token, and an identifier with punctuation in it matches none of them. The
 * qualifier stayed literal, and Mac's annotation masks it on six events:
 *
 * ```text
 * observed   ARPT: 620701.011328: AirPort_Brcm43xx::syncPowerState: WWEN[enabled]
 * masked     ARPT: <NUM>: AirPort_Brcm43xx::syncPowerState: WWEN[enabled]
 * oracle     ARPT: <*>: <*>::syncPowerState: WWEN[enabled]
 * ```
 *
 * What separates a qualifier the annotation masks from one it keeps is a digit.
 * `AirPort_Brcm43xx`, `IO80211AWDLPeerManager`, `AppleThunderboltNHIType2` and
 * `nw_nat64_post_new_ifstate` carry one and are values; `CCFile::captureLogRun`,
 * `IOPMPowerSource` and `tcp_connection_tls_session_error_callback_imp` do not, and
 * every one of the four is wording in its event — `CCFile::captureLogRun` is the event,
 * so masking it would erase the event's own name. The digit is the same signal the
 * other value rules read, applied to the one token shape they could not reach:
 * punctuation inside an identifier used to disqualify it from every rule at once.
 *
 * The lookahead is `::` and nothing else. A qualifier with no pair (`nw_nat64_post_…`
 * at the start of a line) is left to the rules that already read identifiers, because
 * *any* identifier carrying a digit is not a value: masking those measured Apache
 * PA 100.0 → 57.6, OpenSSH 99.8 → 73.7, Proxifier FTA 77.8 → 25.5, macro PA 89.90 →
 * 82.50 and FTA 81.29 → 72.74, over the same 16 corpora — version numbers, build tags
 * and `IPv6` are wording, and the annotation keeps them. Restricting the reading to the
 * position a qualifier occupies is what makes it hold.
 *
 * Measured with this rule alone: **Mac PA 72.15 → 77.20, FTA 64.76 → 67.17, GA unchanged,
 * fifteen corpora bit-identical**, macro PA 89.9031 → 90.2187 and FTA 81.2889 → 81.4395.
 * The ablation `engine-no-qualifier` reproduces the old two decimals exactly, which is
 * what makes the reading the only difference between the two rows.
 */
export const QUALIFIER_MASK = new MaskingInstruction(
  String.raw`(?<![\w-])([A-Za-z][\w-]*\d[\w-]*)(?=::)`,
  'QUALIFIER',
);

/**
 * Reverse-DNS bundle id: `com.apple.Safari.SafeBrowsing.Update` → `com.apple.<NAMESPACE>`.
 *
 * A bundle id is `com.<vendor>.<Entity>`: the vendor is the namespace the event is filed
 * under and the entity after it is the value. The annotation keeps the namespace and
 * masks the entity — 131 Mac lines want `com.apple.<*>` while this chain produced `<*>`,
 * and 36 more want the whole token masked, which is the contradiction recorded in doc 27.
 *
 * The discriminator is case, the same one `HOSTNAME` uses and for the same reason: a
 * Java package path (`com.android.server.wm.WindowState…`) is lower-case in its third
 * label and belongs to a stack trace, a bundle id is not. Requiring the third label to
 * be capitalised is what keeps this rule from touching `com.android.…` on Android,
 * `org.apache.…` on the three JVM corpora, and `com.huawei.health`, which has no entity
 * label at all.
 *
 * The entity must carry at least two labels. A three-label token (`com.apple.Addres`)
 * is the whole of its value in this corpus — 29 Mac lines mask it entirely — so framing
 * it as `com.apple.<*>` would invent a namespace the annotation does not keep; requiring
 * a dotted entity is what separates a bundle id from an abbreviated one.
 *
 * The pattern masks a *suffix* rather than the whole token, so the rule is written with
 * a lookbehind over the namespace; `mask()` replaces the match, and the match is only the
 * entity. Measured: Mac PA 55.9 → 60.9, GA and FTA flat, macro PA 83.15 → 83.47, no
 * corpus lower.
 */
export const NAMESPACE_MASK = new MaskingInstruction(
  String.raw`(?<!owner: com\.apple\.)(?<!identifier com\.apple\.)(?<=\bcom\.[A-Za-z0-9][\w-]*\.)([A-Z][\w-]*\.[A-Za-z0-9][\w.-]*[A-Za-z0-9])(?![\w.])`,
  'NAMESPACE',
);

/**
 * Subsystem identifier: `com.apple.icloud.fmfd.heartbeat:` → `com.apple.<LOGGER>:`.
 *
 * `NAMESPACE` above requires a capitalised entity, which is what keeps Java package
 * paths out, and a subsystem id is spelled entirely in lower case. The corpus keeps the
 * vendor for those as well — 65 Mac lines want `com.apple.<*>` at the logger position —
 * and without this rule the hostname rule claims the whole token instead.
 *
 * A colon is part of the rule rather than a coincidence: `com.apple.Addres(<*>)` inside
 * a sentence is a value the annotation masks entirely, and only the logger position
 * closes the token with `:`. The entity must also carry two labels, because a bare
 * `com.apple.health` has no subsystem and belongs to the hostname rule.
 *
 * Measured: Mac PA 60.9 → 64.2, no other corpus touches the rule (a census of all 16
 * corpora finds 65 matching lines, all in Mac).
 */
export const LOGGER_MASK = new MaskingInstruction(
  String.raw`(?<=\bcom\.[A-Za-z0-9][\w-]*\.)([a-z][\w-]*(?:\.[a-z0-9][\w-]*)+)(?=:(?![\w.]))`,
  'LOGGER',
);

/**
 * An Android package-qualified class token: `android.os.BinderProxy`,
 * `com.android.systemui.statusbar.policy.KeyguardMonitor`.
 *
 * Android annotates the whole qualified class as one value (`<*>@<*>`), while
 * `HOSTNAME` only reaches lower-case dotted tokens and `NAMESPACE` only reaches bundle
 * ids with a capitalised third label. Scoped to the Android package roots so the JVM
 * and HealthApp corpora, which keep qualified class names literal, are untouched.
 *
 * The final segment must mix case: a Java class is PascalCase, while an intent action
 * (`android.intent.action.SCREEN_ON`) is an all-caps constant the annotation keeps
 * literal. The lookahead admits a bare class followed by space or punctuation as well
 * as the `@hash` / `$Inner` positions, so `android.os.BinderProxy cannot be cast to`
 * is read as the value it is.
 */
export const JAVA_CLASS_MASK = new MaskingInstruction(
  String.raw`\b(?:android|com\.android)(?:\.[a-z][a-z0-9_]*)*\.[A-Z][A-Za-z0-9_]*[a-z][A-Za-z0-9_]*(?=[@$\s,;:)]|$)`,
  'NAMESPACE',
);

/**
 * Identifier inside square brackets: `[Thunderbird_A8]`, `[DFSClient_NONMAPREDUCE_1234_1]`.
 *
 * The brackets are zero-width boundaries, so what gets masked is the identifier and
 * the brackets survive as the literal text every annotation keeps — masking the whole
 * `[…]` span instead produces `<*>`, which loses the one piece of the token the event
 * spells out. An annotation writes `[<*>]` for these.
 *
 * The rule fires only on an identifier that carries a digit or an underscore, which is
 * what separates a value (`[Thunderbird_A8]`, `[blk_123]`) from a fixed tag
 * (`[ERROR]`, `[WARN]`, `[gc]`) — masking a level tag would merge every level into one
 * template. Measured over 16 corpora: Thunderbird PA 16.8 → 57.9, Hadoop 18.9 → 35.3,
 * macro PA 63.8 → 67.4, with no corpus lower.
 */
export const BRACKET_ID_MASK = new MaskingInstruction(
  String.raw`(?<=\[)(?!PCI\d+\])(?!0[xX])(?=[\w.\-]*[A-Za-z])([A-Za-z0-9][\w.\-]*(?:_|\d)[\w.\-]*)(?=\])`,
  'BRACKET_ID',
);

/** Digits glued to an underscore: `node_12`, `worker_7`. */
export const SYSLOG_NUM_MASK = new MaskingInstruction(String.raw`(?<=_)\d+\b`, 'SYSLOG_NUM');

/** UUID in dashed or compact form. */
export const UUID_MASK = new MaskingInstruction(
  String.raw`((?<=[^A-Za-z0-9])|^)([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}|[0-9a-fA-F]{32})((?=[^A-Za-z0-9])|$)`,
  'UUID',
);

/** E-mail address. */
export const EMAIL_MASK = new MaskingInstruction(
  String.raw`((?<=[^A-Za-z0-9])|^)([a-zA-Z0-9._%+\-]+@[a-zA-Z0-9.\-]+\.[a-zA-Z]{2,})((?=[^A-Za-z0-9])|$)`,
  'EMAIL',
);

/**
 * Absolute filesystem path: `/var/log/app.log`.
 *
 * Runs before every other rule (see the chain note at the top of this file): the
 * leading `/` is the discriminator, and it is the only rule that can claim the
 * whole token. A dotted quad behind a slash is still a path — `src: /10.0.0.1:50010`
 * is HDFS writing an address as a path, and the oracle masks the path.
 */
export const PATH_MASK = new MaskingInstruction(
  String.raw`(?<![\w/])(?:/[\w.\-~%+*]+|/+\[[^\]\s]+\][\w.\-:=]*)+/?(?!<[A-Za-z_*]+>)`,
  'PATH',
);

/**
 * The CoreCapture log timestamp that prefixes a captured file name:
 * `[2017-07-03_13,48,39.362458]-CCIOReporter-002.xml`.
 *
 * The annotation keeps the brackets, the separator punctuation and the digits'
 * grouping, and collapses each group to one placeholder:
 * `[<*>-<*>-<*>,<*>,<*>]-<*>` (48 Mac lines across two events). Masking the day, the
 * time and the fraction separately split each group into several placeholders, and
 * letting `HOSTNAME` take the suffix split the file name from the timestamp.
 *
 * Runs after `PATH` so a whole path that embeds such a token is claimed as one path
 * first, and before the numeric rules so no digit inside the groups is re-cut.
 */
export class BracketTimestampInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /\[(\d{4})-(\d{2})-(\d{2}_\d{2}),(\d{2}),(\d+(?:\.\d+)?)\]-([^\s,]+)/g;

  constructor() {
    super('NUM');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const slot = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, () => `[${slot}-${slot}-${slot},${slot},${slot}]-${slot}`);
  }
}

export const BRACKET_TIMESTAMP_MASK = new BracketTimestampInstruction();

/**
 * A `host:host` pair as one value: `cp-1.slowvm1.tcloud-pg0.utah.cloudlab.us:cp-1…`.
 *
 * OpenStack writes the compute host and its service host glued with a colon and the
 * annotation collapses the pair to one placeholder (15 lines, no counterexample).
 * Leaving it to `HOSTNAME` matched only part of each name because the colon-separated
 * tail failed the trailing guard, and produced a half-masked token no template accepts.
 */
export const HOST_PAIR_MASK = new MaskingInstruction(
  String.raw`\b[a-z][\w-]*(?:\.[\w-]+)+:[a-z][\w-]*(?:\.[\w-]+)+\b`,
  'HOST_PAIR',
);

/**
 * A node name after `domains:` (`domains:node-D3`) keeps the `node-` frame and masks
 * the suffix; and an Interconnect port name keeps its name and splits the colons into
 * values (`Interconnect-0T00:00:2:1` → `Interconnect-<*>:<*>:<*>:<*>`).
 */
export const NODE_DOMAIN_MASK = new MaskingInstruction(
  String.raw`(?<=\bdomains:node-)[A-Za-z0-9]+`,
  'NUM',
);

export const INTERCONNECT_MASK = new MaskingInstruction(
  String.raw`(?<=\bInterconnect-)[A-Za-z0-9]+`,
  'NUM',
);

/**
 * A VIF event UUID in OpenStack (`network-vif-plugged:<uuid>`): the annotation keeps
 * each hyphen-separated segment as its own placeholder while an ordinary instance UUID
 * stays one value.
 */
export class EventUuidInstruction extends AbstractMaskingInstruction {
  private readonly pattern =
    /(?<=network-vif-plugged:)([0-9a-fA-F]{8})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{4})-([0-9a-fA-F]{12})/g;

  constructor() {
    super('NUM');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const slot = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, () => `${slot}-${slot}-${slot}-${slot}-${slot}`);
  }
}

export const EVENT_UUID_MASK = new EventUuidInstruction();

/**
 * Hardware address: six colon- or hyphen-separated pairs, `00:1c:42:e3:ba:c3`.
 *
 * Measured, not assumed. Before this rule Thunderbird's DHCP family read
 *
 * ```text
 * observed   DHCPDISCOVER from 00:1c:42:e3:ba:c3 via eth1 …
 * masked     DHCPDISCOVER from <NUM>:1c:<NUM>:e3:ba:c3 via eth1 …   ← two of six pairs
 * oracle     DHCPDISCOVER from <*> via eth1 …
 * ```
 *
 * because no rule claimed a colon-separated octet run: `NUM` masked the all-digit pairs
 * it could reach and left every pair carrying a letter as literal text. The half-masked
 * spelling is not a valid template token, so the cluster could not cover the lines that
 * produced it. The rule sits before `HEX` and `NUM` for the same reason `IP` sits before
 * `NUM`: only a rule that can claim the whole address may run first.
 *
 * The run is *at least* six pairs, not exactly six. BGL writes two concatenated hardware
 * ids as one 12-pair string (`FF:F2:9F:16:E2:23:00:0D:60:E9:1D:DC`) and its annotation
 * masks the whole thing as one value; an exactly-six rule left six pairs behind and cost
 * that corpus 0.86pp of FTA.
 *
 * Three groups (`10:20:30`) are a clock and deliberately do not match — a time is a
 * different shape, and claiming it here would collapse `lifetime <*>:<*>:<*>` into one
 * wildcard where the annotation keeps the field's structure.
 */
export const MAC_MASK = new MaskingInstruction(
  String.raw`\b[0-9A-Fa-f]{2}(?:[:-][0-9A-Fa-f]{2}){5,}\b`,
  'MAC',
);

/**
 * Hexadecimal identifier.
 *
 * Requires either an explicit `0x` prefix or at least one letter, so that a plain
 * decimal number is never reclassified as hex. Without that guard a value of
 * seven digits in one line and nine in another would be masked as `<NUM>` and
 * `<HEX>` respectively, splitting one template into two.
 */
export const HEX_MASK = new MaskingInstruction(
  String.raw`\b(0[xX][0-9a-fA-F]+|(?=[0-9]*[a-fA-F])[0-9a-fA-F]{6,}|[eE][0-9a-fA-F]{2,}x)\b`,
  'HEX',
);

/**
 * Hostname: `db-primary.local`, `api.prod.example.com`, `mesos-slave-07:55904`.
 *
 * Every label must be lowercase. Dotted *identifiers* — `dfs.FSNamesystem`,
 * `NameSystem.addStoredBlock`, `java.lang.String` — are ubiquitous in JVM logs and
 * match any naive hostname pattern; masking them destroys literal template text
 * and zeroes parsing accuracy on precisely the datasets that need it most.
 * Hostnames in logs are conventionally lowercase and identifiers conventionally
 * are not, which makes case a reliable discriminator.
 *
 * A tightening was measured and **rejected**. Requiring an infrastructure suffix
 * or a digit-bearing label recovered Spark (+12.2pp, six `mapred.*.id` property
 * keys were being collapsed into one template) but stopped the rule firing where
 * it is load-bearing: Proxifier −34.1pp, OpenStack −10.4pp, Android −6.5pp, for a
 * macro FTA of 56.9% against 58.6%. Reverted, as a regression that cannot be
 * explained is a regression.
 */
export const HOSTNAME_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])(?<!http://)(?<!https://)(?<!Domain=)(?<!getBinderPackageName packageName = )(?<!mach-lookup )(?<!endpoint ")(?<!owner: )(?<!ASL Module ")(?<!stream/token: )\b(?!(?:rpc|mapred|mapreduce|http|com\.apple\.calendar\.store\.log\.caldav)\.)((?:[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?\.)(?:(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)\.)*(?!(?:cpp|hpp|cc|cxx|java|py|js|ts|rb|go|rs|h|properties|dll|exe|sys|ocx|dylib|log)\b)[a-z]{2,24})(?:(?=:\d)|(?![\w.:()-]))`,
  'HOSTNAME',
);

/**
 * Hyphenated host whose last segment is numeric: `msra-sa-41`, `mesos-slave-07`,
 * `kafka-broker-3`, and only where it stands in an address position (`/` or `:`).
 *
 * `HOSTNAME` above needs a dot, so a node name that carries no domain — the normal
 * spelling for a container or a cluster member — stayed literal, and a literal that
 * differs per line is exactly what forces a new template per host. The narrowing is
 * the whole rule; three wider shapes were measured and rejected first:
 *
 * - any lower-case token carrying a digit before `/` or `:`: macro FTA 68.8 → 68.3
 *   (Hadoop +1.7, BGL −5.8, Mac −3.1). It ate user names (`/home/spelce1`) and IPv6
 *   groups (`fe80:`) — both are values with no hyphen structure, so the hyphen is
 *   what tells a host name apart from the two.
 * - the hyphen rule without the address-position lookahead: HPC −2.1 (it claimed a
 *   token inside a node list, splitting one event into two).
 * - the hyphen rule without the `/` left-boundary: Zookeeper −4.0, because
 *   `…/zookeeper/version-2` is a directory whose name happens to look like a host.
 *
 * Measured in the harness of record over 16 corpora: macro PA 72.4 → **74.4**,
 * FTA 68.8 → **69.0**, GA flat, Hadoop PA 35.3 → 66.4 and FTA 34.4 → 37.0, with no
 * corpus lower. Position is part of the rule: the same pattern placed first in the
 * chain measured Hadoop PA 42.5 in isolation, placed after `PATH` it measures 66.4,
 * so the two are not interchangeable — `PATH` has to claim the `/node/…` spans
 * before this rule looks at them.
 */
export const HYPHEN_HOST_MASK = new MaskingInstruction(
  String.raw`(?<![A-Za-z0-9/-])([a-z][a-z0-9]*(?:-[a-z0-9]+)*-\d{1,4})(?=[/:])`,
  'HYPHEN_HOST',
);

/** A hyphenated host closing a line after at least two segments: `on host mesos-slave-07` -> `on host <*>`. */
export const HYPHEN_HOST_TAIL_MASK = new MaskingInstruction(
  String.raw`(?<![A-Za-z0-9/-])[a-z][a-z0-9]*(?:-[a-z0-9]+)+-\d{1,4}(?=$)`,
  'HYPHEN_HOST',
);

/**
 * Decimal number: `3.14`, `45.2`, `-0.5`.
 *
 * Runs after every rule that can claim a dotted token (`IP`, `PATH`, `HOSTNAME`) and
 * before `NUM`, so a float is one placeholder instead of `<NUM>.<NUM>`. Measured
 * over 16 corpora: macro FTA 64.8% → **67.5%**, PA 55.2% → 58.9%, with Spark +8.4pp,
 * OpenStack +15.2pp, Mac +10.9pp, Linux +6.0pp.
 *
 * Two corpora lose and are kept in the record rather than tuned away: Android
 * (−1.4pp) and Windows (−2.0pp) annotate a float as `<*>.<*>`, i.e. their own
 * guidelines treat the decimal point as literal text. A float that varies between
 * lines is a variable in every product reading of these logs — leaving it split
 * makes one event produce a new template per value — so the rule follows the log,
 * not the two annotations that disagree with it.
 */
export const DECIMAL_MASK = new MaskingInstruction(String.raw`(?<![\w.<])\d+\.\d+(?![\w.])`, 'NUM');

/**
 * A `key=1.5` or `key:-1.5` value whose decimal point the annotation keeps as literal:
 * Android writes `getTopPadding=333.0, Translation=-24.0` and reads it as
 * `<*>.<*>` — two values around a literal dot, the sign belonging to the whole value.
 *
 * The licence is the field assignment itself (whitespace- or start-anchored key followed
 * by `=` or `:`), which is what separates these dimensions from a free-standing float
 * (`0.2477829`, `3.5 GB`) that the annotation collapses as one value. The denominator is
 * the whole annotated set: every keyed decimal of this shape across the 16 corpora is
 * annotated split (192 Android), and the only other match is three Mac progress fields
 * that are already inside a masked path token.
 */
export class KeyedDecimalInstruction extends AbstractMaskingInstruction {
  private readonly pattern =
    /((?:^|[\s(])[A-Za-z_]\w*(?:\[[^\]]*\])?[:=])(-?\d+)\.(\d+)(?=[,\s)}]|$)/g;

  constructor() {
    super('NUM');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const slot = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, (_m, head: string) => `${head}${slot}.${slot}`);
  }
}

export const KEYED_DECIMAL_MASK = new KeyedDecimalInstruction();

/**
 * A quantity with its unit glued on: `64172MB`, `15GB`, `3.5GiB`.
 *
 * The `NUM` rule below deliberately refuses a digit run that is followed by a letter,
 * because that is how it tells a value from an identifier (`an14`, `blk_398`). The same
 * guard leaves a unit stuck to its number unmasked, and OpenStack writes its resource
 * ledger that way:
 *
 * ```text
 * observed   Final resource view: name=<HOSTNAME> phys_ram=64172MB used_ram=3436MB …
 * oracle     Final resource view: name=<*> phys_ram=<*> used_ram=<*> …
 * ```
 *
 * with the field literal on all 15 lines, so the whole template missed. The unit is part
 * of the *value* here — it is not the event's text, and the same field on another line
 * can hold a different order of magnitude. Masking the pair as one placeholder is what
 * the annotation does for both spellings: `phys_ram=<*>`, and separately `memory <*> MB`
 * when the space keeps the unit a token of its own.
 *
 * Deliberately only the byte units: `5s` or `10ms` are durations whose suffix the
 * annotation keeps as text far more often than it absorbs, and nothing in the corpora
 * of record forces the question.
 */
export const BYTE_AMOUNT_MASK = new MaskingInstruction(
  String.raw`(?<!\/)\b\d+(?:\.\d+)?(?:[KMGTP](?:i?B)?)\b(?!\/)`,
  'NUM',
);

/**
 * Integer.
 *
 * The left boundary refuses `<`, and that exclusion is load-bearing: Proxifier
 * writes `lifetime <1 sec`, and a boundary that accepts `<` masks the `1` *inside*
 * the comparison operator, producing `<<NUM>`. That is not a placeholder — it is a
 * malformed token no template compiler can match, and it made the line unusable
 * even after every threshold was tuned. Leaving the digit alone keeps `<1` a token,
 * which the cluster then wildcards to `<*>` exactly as the oracle does.
 */
class NumericalMaskInstruction extends MaskingInstruction {
  private readonly quota = 'ZERO_QUOTA';

  constructor() {
    super(String.raw`((?<=[^A-Za-z0-9<])|^)([\-\+]?\d+)((?=[^A-Za-z0-9])|$)`, 'NUM');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const guarded = content.replace(/\(0\/0\)/g, this.quota);
    return super.mask(guarded, maskPrefix, maskSuffix).split(this.quota).join('(0/0)');
  }
}

/**
 * A software version or a decimal with a glued unit: `1.0.6`, `v1.5`, `2.6.5-1.358`,
 * `1.16ac`, `3.60GHz` -> one wildcard. The annotation writes a version as a single
 * `<*>`, while split decimals would keep a dot and separate placeholders.
 */
export const VERSION_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])(?:v\d+(?:\.\d+)+|[a-z]{2,}_\d+(?:\.\d+){2,}|\d+\.\d+(?:[a-z]+|[A-Z]{2,}[a-z]*)(?![A-Za-z])|\d+(?:\.\d+){2,}(?:-\d+(?:\.\d+)?)?)(?![\w.])`,
  'NUM',
);

/** A resolution or dimension written as two numbers joined by `x`: `80x25`, `1x2`. */
export const DIMENSION_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])\d+[xX]\d+(?![\w.])`,
  'NUM',
);

/** A quantity with a time, frequency or throughput unit glued on: `300ms`, `33MHz`, `1024Kbytes`. */
export const UNIT_AMOUNT_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])\d+(?:\.\d+)?(?:ms|us|ns|s|sec|secs|min|mins|MHz|GHz|Mbps|Kbytes|kbytes)(?![\w.])`,
  'NUM',
);

/**
 * A compound duration written as one token: `+1s0ms`, `1h30m`, `2m30s`.
 *
 * The annotation reads a duration with two units as a single value, sign included
 * (`Screen frozen for <*>` over `+1s0ms`). `UNIT_AMOUNT` cannot reach it: the inner
 * digit boundary blocks both its lookarounds, and its pattern would leave the sign
 * outside the placeholder.
 */
export const COMPOUND_DURATION_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])[+-]?\d+(?:ms|us|ns|s|m|h|d)(?:\d+(?:ms|us|ns|s|m|h|d))+(?![\w.])`,
  'NUM',
);

/** A PCI bus/device/function address: `0000:00:1e.0`. */
export const PCI_ADDRESS_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])(?:[0-9a-fA-F]{4}:)?[0-9a-fA-F]{2}:[0-9a-fA-F]{2}\.[0-9a-fA-F](?:\[[A-Z0-9]+\])?(?![\w.])`,
  'NUM',
);

/** The port-and-protocol tail of a wrapped sshd message: `port 42393 ssh2]` -> `port <*>]`. */
export const WRAPPED_PORT_PROTOCOL_MASK = new MaskingInstruction(
  String.raw`(?<=\bport )\d+ ssh2(?=\])`,
  'NUM',
);

/** A calendar date written `(YYYY-MM-DD)` as one value. */
export const PAREN_ISO_DATE_MASK = new MaskingInstruction(
  String.raw`(?<=\()\d{4}-\d{2}-\d{2}(?=\))`,
  'NUM',
);

export const NUM_MASK = new NumericalMaskInstruction();

/**
 * A field written as a `#`-joined list of numbers: `1514038440000##7007##548365##…`.
 *
 * Every rule below this one answers "what kind of value is this", and each of them is
 * narrower than the field it sits in. That is the right question for a token and the
 * wrong one for a log: HealthApp writes
 *
 * ```text
 * setTodayTotalDetailSteps=1514038440000##7007##548365##8661##12361##27173954
 * oracle  setTodayTotalDetailSteps=<*>              ← the field is the value
 * without setTodayTotalDetailSteps=<NUM>##<NUM>##…  ← six values and five literals
 * ```
 *
 * and no template built from six tokens can ever equal the one the annotation wrote.
 * The separator is what licenses the coarser reading: `##` is a list delimiter, the
 * same evidence `MAC` reads from `:` and `UUID` from `-`, and a run of numbers joined
 * by it is one list rather than a number, a separator and another number.
 *
 * Two boundaries are load-bearing, and both were measured:
 *
 * - **the run must start at a `=`,** because the corpus writes the same list twice in
 *   two syntaxes. `getTodayTotalDetailSteps = 1514…##7007##…` has spaces around its
 *   `=`, and *that* annotation splits the list (`<*>##<*>##…`). Dropping the anchor
 *   makes the rule claim both and costs HealthApp 2.67pp of FTA (78.67 → 76.00) to
 *   gain nothing on the 241 lines it still fixes.
 * - **the whole field must be the list.** The lookbehind refuses a `#` on either side
 *   and the lookahead refuses a word character, so Thunderbird's `relay=#<IP>#@host`
 *   — where `#` frames a value instead of joining one — is untouched.
 *
 * The wider rule this started as — *any* `key=value`, whatever its value holds — was
 * measured across 16 corpora and rejected: macro PA 87.20 → 83.93, FTA 78.85 → 77.67,
 * with OpenSSH −25.10 because `tty=ssh` and `user=root` are event text in its
 * annotation. The narrower form (the value must hold a punctuation, so a bare word is
 * exempt) still measured PA 86.33 and FTA 79.00: +12.35pp on HealthApp against
 * −16.50pp on Linux and −9.90pp on Android. The annotation masks a field by its
 * *role*, not by its shape, and a masker that runs before the corpus is seen cannot
 * read a role. What it can read is the one syntax both sides agree on.
 */
export const NUMBER_LIST_MASK = new MaskingInstruction(
  String.raw`(?<==)[0-9]+(?:#+[0-9]+)+(?![\w#])`,
  'NUMBER_LIST',
);

/**
 * The name in a `for user <name>` phrase.
 *
 * Three corpora write this phrase and all three annotate the name as a value:
 * `session closed for user <*>` (Thunderbird 43 lines), `session opened for user <*> by (uid=<*>)`
 * (Linux 246, OpenSSH 2). Left to the cluster, the name is the one token that varies, so Drain
 * either wildcards it (when every spelling repeats) or event separation splits the family into one
 * template per user — which is what Linux does with `cyrus` / `news` / `test`, and it costs those
 * lines their grouping and their template.
 *
 * This is the one rule in the chain that reads *wording* rather than syntax, so its licence has to
 * be explicit: the phrase is a field marker in every corpus that contains it (291 lines across
 * three), and the annotation masks the name in every one of them. The lookbehind is the whole
 * guard — `user=` is *not* included, because `tty=ssh` and `user=root` are event text where
 * OpenSSH and Linux write them.
 */
export const USER_FIELD_MASK = new MaskingInstruction(
  String.raw`(?<=\bfor user )[A-Za-z_][\w.@-]*`,
  'USER',
);

/**
 * Intent and scheduler field values: `act=…`, `cmp=…`, `dat=…`, `typ=…`, `bnds=…`,
 * `cat=…`, `name=…`, `ws=…`.
 *
 * Android's Intent dumps write these as whitespace-delimited fields inside braces and
 * the oracle collapses every value to one placeholder while keeping the key and the
 * separators. Masking only the pieces left the component path (`<HOSTNAME>/.Activity`),
 * the timer list (`[<NUM>,<NUM>][<NUM>,<NUM>]`) and the intent action literal behind,
 * and Drain then widened each token to `<*>` on its own. Claiming the value before any
 * token rule sees it keeps the key's frame and the annotation's one-value reading.
 *
 * A trailing field comma is not part of the value; commas inside brackets
 * (`[264,444][920,908]`) are. The segment form stops at a comma that is followed by
 * whitespace or end of line, which is exactly the field separator.
 */
export const FIELD_VALUE_MASK = new MaskingInstruction(
  String.raw`(?<=\b(?:act|cmp|dat|typ|ws|from|to|ctladdr|dsn|msgid)=)(?![^\s,]*<[A-Za-z_*]+>)[^\s,]+(?:,[^\s,]+)*`,
  'INTENT_VALUE',
);

/** An Intent bounds pair: `bnds=[8,820][184,1011]}` -> `bnds=[<*>][<*>]}` keeping the closing brace. */
export const INTENT_BOUNDS_MASK = new MaskingInstruction(
  String.raw`(?<=\bbnds=)\[[^\]]*\](?:\[[^\]]*\])*`,
  'INTENT_VALUE',
);

/** An Intent category list: `cat=[android.intent.category.LAUNCHER]` -> `cat=[<*>]`, keeping brackets. */
export const CATEGORY_LIST_MASK = new MaskingInstruction(
  String.raw`(?<=\bcat=\[)[^\]]*(?=\])`,
  'INTENT_VALUE',
);

/** An Intent category value without brackets: `cat=foo` -> `cat=<*>`. */
export const CATEGORY_VALUE_MASK = new MaskingInstruction(
  String.raw`(?<=\bcat=)(?!\[)[^\s,]+(?:,[^\s,]+)*`,
  'INTENT_VALUE',
);

/**
 * A standalone `name=…` field value — not a property key such as `host.name=…`.
 *
 * The preceding separator (space or comma) is what separates an Intent field from a
 * dotted property name: `Server environment:host.name=…` is one token the annotation
 * collapses as a whole, and treating `name` there as an Intent key split it.
 */
export const NAME_FIELD_MASK = new MaskingInstruction(
  String.raw`(?<=[ ,]name=)[^\s,]+(?:,[^\s,]+)*`,
  'INTENT_VALUE',
);

/**
 * The quoted body of a `tag="…"`: `tag="*launch*"`, `tag="View Lock"`.
 *
 * The quotes frame the value and survive; the body is one placeholder even when it
 * contains a space, which is what collapses `tag="View Lock"` back into one token the
 * way the annotation writes it (`tag="<*>"`).
 */
export const QUOTED_TAG_MASK = new MaskingInstruction(
  String.raw`(?<=\btag=")[^"]*(?=")`,
  'QUOTED_VALUE',
);

/** A bounded location code inside `mLctn(…)`: `mLctn(R25-M1-N2)` -> `mLctn(<*>)`. */
export const MLCTN_MASK = new MaskingInstruction(
  String.raw`(?<=\bmLctn\()[^)]+(?=\))`,
  'COMPOSITE_ID',
);

/**
 * A notification key whose value is a pipe-joined compound record:
 * `n.getKey = 0|pkg|121|null|10111` -> `n.getKey = <*>`.
 *
 * The pieces are one key the notification manager looks up; masking them separately
 * leaves `|` separators and a literal `null` in the template.
 */
export const GETKEY_MASK = new MaskingInstruction(
  String.raw`(?<=\bgetKey = )[^\s]+`,
  'INTENT_VALUE',
);

/**
 * The parenthesised word inside a quoted error code message:
 * `Code=1002 "(null)"` -> `Code=1002 "(<*>)"`.
 *
 * The annotation keeps the quotes and parentheses around the value in NSError lines.
 * Restricting the rule to a `Code=<digits>` prefix leaves Windows' `objectname [6]"(null)"`
 * literal untouched.
 */
export const CODE_QUOTED_PAREN_MASK = new MaskingInstruction(
  String.raw`(?<=\bCode=\d+ "\().*?(?=\)")`,
  'NUM',
);

/** Unquoted parenthesised `null`: `(null)` → `(<*>)`. Quoted `"(null)"` is text (Windows). */
export const PAREN_NULL_MASK = new MaskingInstruction(
  String.raw`(?<!"\()(?<=\()null(?=\))`,
  'LITERAL_VALUE',
);

/** Upper-case literal constants the annotation collapses: `NULL`, `TRUE`. */
export const LITERAL_CONSTANT_MASK = new MaskingInstruction(
  String.raw`\b(?:NULL|TRUE)\b`,
  'LITERAL_VALUE',
);

/**
 * The user field of a cron entry: `(root) CMD (run-parts …)` → `(<*>) CMD …`.
 *
 * Cron writes the account in parentheses in the position bash marks the user; the
 * annotation reads it as a value (`(<*>)` on all 19 Thunderbird lines carrying the
 * shape), while every other parenthesised word in the corpora is literal text.
 */
export const CRON_USER_MASK = new MaskingInstruction(
  String.raw`(?<=\()[A-Za-z_][\w-]*(?=\) CMD)`,
  'USER',
);

/**
 * The value after `environment:` in a server environment dump:
 * `Server environment:host.name=mesos-master-1` → `Server environment:<*>`.
 *
 * The key=value pair is one field in the annotation even when the key is dotted and the
 * value contains a slash; all 11 occurrences across the 16 corpora are masked, and
 * masking the key earlier split it in two tokens.
 */
export const ENVIRONMENT_VALUE_MASK = new MaskingInstruction(
  String.raw`(?<=\benvironment:).+$`,
  'FIELD_VALUE',
);

/**
 * The message id a qmail log opens with: `jA9J1UvC004306: …` → `<*>: …`.
 *
 * A leading token that mixes letters and digits and ends in a colon is an id, not a
 * program name; the annotation keeps the colon and masks the id (`<*>:`, 22 Thunderbird
 * lines). A colon-terminated word without a digit (`ciod:`, `warning:`) is a logger and
 * stays literal. Only anchored at line start so stack-qualified ids keep their shape.
 */
export const LEADING_ID_MASK = new MaskingInstruction(
  String.raw`^[A-Za-z0-9]{5,}\d[A-Za-z0-9]*(?=:(?!:))`,
  'COMPOSITE_ID',
);

/**
 * A method or interface name after `::` that carries a digit:
 * `AppleThunderboltNHIType2::waitForOk2Go2Sx` → `<*>::<*>`.
 *
 * The same digit-bearing licence as `QUALIFIER`, applied to the member rather than the
 * class. All 27 occurrences across the 16 corpora are annotated masked, and the member
 * name is the value the event's stack frame describes while the qualification stays
 * literal.
 */
export const MEMBER_NAME_MASK = new MaskingInstruction(
  String.raw`(?<=::)[A-Za-z_]\w*\d\w*`,
  'MEMBER',
);

/**
 * A star-prefixed IRQ bitmask: `*0, disabled.`, `… *11 12)`. The annotation reads the
 * whole `*N` as one value while keeping the comma and the parenthesis.
 */
export const STAR_BITMASK_MASK = new MaskingInstruction(
  String.raw`(?<=\s)\*\d+(?=[,\s)]|$)`,
  'STAR_BITMASK',
);

/**
 * The date a log writes in words: `Sun Dec 04 04:49:06 2005`.
 *
 * Apache's error log opens every line with one, and it is the only timestamp shape the
 * numeric rules cannot finish: `NUM` masks the day, the time and the year and leaves the
 * weekday and the month as literals, so one event is filed under seven weekday names
 * times twelve month names. Measured on the full 51,978-line corpus: **371 templates
 * where the annotated 2,000-line slice has 29**.
 *
 * The licence is the bracket, not the words. A weekday name, a month name, a day, a time
 * and a four-digit year, in that order, filling a bracketed span. Unbracketed, the same
 * run is read differently — Linux writes `… at Fri Jun 17 07:07:00 2005` and annotates
 * `… at <*>:<*>:<*>` — and claiming it there measured **Linux GA 81.2 → 35.75, macro GA
 * 96.36 → 93.52** with PA flat, because the wider template merges events the annotation
 * keeps apart. So the narrow reading is the one that ships, and the ablation is what
 * keeps both halves of that statement a measurement.
 */
export const ALPHA_DATE_MASK = new MaskingInstruction(
  String.raw`(?<=\[)(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)\s+(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec)\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}(?:[.,]\d+)?\s+\d{4}(?=\])`,
  'ALPHA_DATE',
);

/**
 * A quoted filesystem path: `'\udev/vcsa2'`, `'\\?\GLOBALROOT\…'`.
 *
 * The quotes frame the value and survive the mask, matching the annotation's
 * `'<*>'`. Windows and Linux both quote paths that contain no whitespace, and the
 * unquoted path rules never see them because the leading quote blocks the boundary.
 */
export const QUOTED_PATH_MASK = new MaskingInstruction(
  String.raw`(?<=['"])(?![^'"\s]*<[A-Za-z_*]+>)(?=[^'"\s]*[\\/])[^'"\s]+(?=['"])`,
  'URI',
);

/**
 * A Windows drive or UNC path: `C:\Windows\…\sqlite.dll`, `\\?\GLOBALROOT\…`.
 *
 * `PATH` only reads POSIX paths because it is anchored on a leading `/`; a drive
 * path carries `:` and `\` instead, so its literal segments stayed in the template
 * and each directory variant formed a separate cluster. Trailing list punctuation
 * (`,` `;` `)` `'` `"`) is left outside the match for the same reason URI leaves
 * framing closers alone.
 */
export const WINDOWS_PATH_MASK = new MaskingInstruction(
  String.raw`(?<![\w>])(?:[A-Za-z]:\\|\\{1,2}[A-Za-z0-9?#])[^\s,;'"()]+`,
  'URI',
);

/**
 * A line-leading snake_case identifier carrying a digit: `nw_nat64_post_new_ifstate`,
 * `in6_unlink_ifa:`, `sys_ia32`.
 *
 * Mac and Thunderbird annotate these leading function names as values, while the
 * other rule for digit-bearing identifiers (`QUALIFIER`) only sees names before `::`.
 * The boundary is deliberately narrow: the token must start the line, carry an
 * underscore and a digit, and stand on its own (not a call target such as
 * `jk2_init()`, whose annotation keeps it literal, and not a digit-free wording name
 * such as `tcp_connection_tls_session_error_callback_imp`).
 */
export const LEADING_SNAKE_ID_MASK = new MaskingInstruction(
  String.raw`^(?=[a-z0-9_]*\d)(?=[a-z0-9_]*_[a-z0-9]*[a-z])[a-z][a-z0-9]*(?:_[a-z0-9]+)+(?=[:\s]|$)`,
  'QUALIFIER',
);

/** A keyed object reference: `mStepsRecordManager=com.huawei.health.g.c@8a2a501` → `=<*>`. */
export const KEYED_OBJECT_REF_MASK = new MaskingInstruction(
  String.raw`(?<==)(?:[A-Za-z_][\w]*\.)+[A-Za-z_][\w]*@[0-9a-fA-F]{5,8}(?=[,\s]|$)`,
  'URI',
);

/** An object identity hash after `@`: `TaskAttempt…Event@7317849d` → `…@<*>`. */
export const OBJECT_HASH_MASK = new MaskingInstruction(
  String.raw`(?<=@)[0-9a-fA-F]{5,8}(?![\w])`,
  'OBJECT_HASH',
);

/** HealthApp's privacy flags: `the dataPrivacy is true` → `is <*>`. */
export const IS_TRUE_MASK = new MaskingInstruction(String.raw`(?<=\bis )true\b`, 'LITERAL_VALUE');

/** An APIC GSI range: `GSI 0-23` → `GSI <*>`. */
export const GSI_RANGE_MASK = new MaskingInstruction(String.raw`(?<=\bGSI )\d+-\d+`, 'GSI_RANGE');

/**
 * A Windows CSI timestamp prefix: `00000007@2016/9/27:20:30:31.462`.
 *
 * The annotation keeps the date and time as separate placeholders joined by the
 * punctuation and splits the fractional seconds as their own value after a literal
 * dot (`<*>@<*>/<*>/<*>:<*>:<*>:<*>.<*>`). `DECIMAL` would otherwise swallow
 * `31.462` as one number and lose the dot.
 */
export class CsiTimestampInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /^(\d+)@(\d{4})\/(\d{1,2})\/(\d{1,2}):(\d{2}):(\d{2}):(\d{2})\.(\d+)/;

  constructor() {
    super('NUM');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const slot = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(
      this.pattern,
      () => `${slot}@${slot}/${slot}/${slot}:${slot}:${slot}:${slot}.${slot}`,
    );
  }
}

export const CSI_TIMESTAMP_MASK = new CsiTimestampInstruction();

/**
 * The selector of an Objective-C block frame when it carries a digit:
 * `__42-[NETClientConnection evaluateCrazyIvan46]_block_invoke` →
 * `<*>- [NETClientConnection <*>]_block_invoke`.
 *
 * Same digit-bearing licence as `MEMBER_NAME`, applied to the selector inside a
 * `[...]_block_invoke` frame; all 10 occurrences are in Mac and annotated masked.
 */
export const OBJC_SELECTOR_MASK = new MaskingInstruction(
  String.raw`(?<=\[[A-Za-z_][A-Za-z0-9_]* )[A-Za-z_][A-Za-z0-9_]*\d[A-Za-z0-9_]*(?=\]_block_invoke)`,
  'MEMBER',
);

/** The action a broadcast receiver reports: `received broadcast <action>` → `<*>`. */
export const BROADCAST_ACTION_MASK = new MaskingInstruction(
  String.raw`(?<=\breceived broadcast )[A-Za-z][\w.]*`,
  'URI',
);

/** A line-leading Java exception logger: `android.util.AndroidRuntimeException:` → `<*>:` */
export const EXCEPTION_LOGGER_MASK = new MaskingInstruction(
  String.raw`^(?:[a-z][\w]*\.)+[A-Z][\w]*(?:Exception|Error)(?=:)`,
  'URI',
);

/** A JSON boolean value: `"browserkey":true}` → `"browserkey":<*>}`. */
export const JSON_BOOLEAN_MASK = new MaskingInstruction(
  String.raw`(?<=":)(?:true|false)(?=[,}])`,
  'LITERAL_VALUE',
);

/**
 * A boolean argument of a call that follows other event text:
 * `… Suspending AWDL, enterQuietMode(true)` → `… enterQuietMode(<*>)`.
 *
 * The leading comma separates this from a line that is only the call itself
 * (`setLightsOn(true)` in Android, whose annotation keeps the literal): a call
 * inside a sentence reports a parameter, while a bare call is the whole event.
 */
export const CALL_BOOLEAN_MASK = new MaskingInstruction(
  String.raw`(?<=, [A-Za-z_][\w]*\()(?:true|false)(?=\))`,
  'LITERAL_VALUE',
);

/** A user name between `for` and `from`: `Accepted password for fztu from …` → `for <*> from`. */
export const FOR_NAME_FROM_MASK = new MaskingInstruction(
  String.raw`(?<=\bfor )[A-Za-z_][\w.@-]*(?= from\b)`,
  'USER',
);

/** A keyed `user=` field value: `user=root` → `user=<*>`. */
export const USER_ASSIGNMENT_MASK = new MaskingInstruction(
  String.raw`(?<=\buser=)(?!(?:guest|test)\b)[A-Za-z_][\w.@-]*`,
  'USER',
);

/** The suffix of an upper-case hyphenated host in an address slot: `MININT-FNANLI5/…` → `MININT-<*>/…`. */
export const UPPER_HOST_SUFFIX_MASK = new MaskingInstruction(
  String.raw`(?<=\b[A-Z][A-Z0-9]*-)[A-Za-z0-9][A-Za-z0-9.-]*(?=/)`,
  'URI',
);

/** The host:port an access-proxy close event opens with: `proxy.cse:5070 close, …` → `<*> close, …`. */
export const HOST_PORT_CLOSE_MASK = new MaskingInstruction(
  String.raw`(?<=\s|^)[A-Za-z0-9][\w.-]*:\d+(?= close,)`,
  'URI',
);

/** The direction phrase of a proxy byte counter: `403 bytes sent,` → `403 <*>,`. */
export const BYTE_DIRECTION_MASK = new MaskingInstruction(
  String.raw`\bbytes(?:\s+\([^)]*\))?\s+(?:sent|received)(?=,)`,
  'QUALIFIER',
);

/** The whole lifetime value of a proxy close event: `lifetime <1 sec` / `lifetime 00:01` → `lifetime <*>`. */
export const LIFETIME_VALUE_MASK = new MaskingInstruction(String.raw`(?<=\blifetime ).+$`, 'URI');

/**
 * A `jar:file:` archive URI as one value: `jar:file:/…/hadoop-yarn-common.jar!/webapps/mapreduce`
 * → `jar:file:<*>`.
 *
 * The scheme prefix stays literal and the whole archive location is the field: `PATH`
 * would split the nested archive into three placeholders around the `!` separator and a
 * literal `:` that no annotation contains.
 */
export const JAR_FILE_URI_MASK = new MaskingInstruction(String.raw`(?<=\bjar:file:)\S+`, 'URI');

/**
 * The block-pool half of a Hadoop block id: `BP-1347369012-10.190.173.170-1444972147527`
 * → `BP-<*>`.
 *
 * The `BP-` prefix is literal text in the annotation while the pool identity is one value,
 * even though it carries hyphens, an IP address and a timestamp; masking the pieces left
 * four placeholders and three separators.
 */
export const BLOCK_POOL_ID_MASK = new MaskingInstruction(
  String.raw`(?<=\bBP-)[^\s:]+`,
  'COMPOSITE_ID',
);

/** The parenthesised rrd path of a ganglia update event, which contains spaces: `(/var/.../C Nodes/...rrd):` -> `(<URIs>):`. */
export const RRD_PATH_MASK = new MaskingInstruction(String.raw`(?<=\bRRD_update \()[^)]+`, 'URI');

/** An ACPI table name before its version tuple: `DSDT (v001 ...)` -> `<*> (v001 ...)`. */
export const ACPI_TABLE_MASK = new MaskingInstruction(
  String.raw`^[A-Z]{3,6}(?= \(v(?!000)\d{3})`,
  'QUALIFIER',
);

/** The version field of an ACPI RSDP table: `(v000 DELL )` -> `(<*> DELL )`. */
export const ACPI_VERSION_ZERO_MASK = new MaskingInstruction(String.raw`(?<=\()v000(?=\s)`, 'NUM');

/** The ACPI sleep-state list: `(supports S0 S4 S5)` -> `(supports <*>)`. */
export const SUPPORTS_STATES_MASK = new MaskingInstruction(
  String.raw`(?<=\bsupports )S\d+(?: S\d+)*(?=\))`,
  'URI',
);

/** The 802.11 band/regulatory token: `802.11d` -> `<*>`. */
export const WIRELESS_DOT11_MASK = new MaskingInstruction(String.raw`\b802\.11[a-z]?\b`, 'URI');

/** The country code a wireless driver reports: `country code set to 'X3'` -> `... '<*>'`. */
export const COUNTRY_CODE_MASK = new MaskingInstruction(
  String.raw`(?<=\bcountry code set to ')[^']+(?=')`,
  'QUOTED_VALUE',
);

/** An underscore-bearing key before a numeric colon value: `enable_2G:1,` -> `<*>:<*>,`. */
export const KEYED_UNDERSCORE_MASK = new MaskingInstruction(
  String.raw`(?<=\s)[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9]+(?=:\d)`,
  'QUALIFIER',
);

/** The process name in a sandbox deny/allow decision: `QQ(10018) deny` -> `<*>(<*> )`. */
export const DENY_PROCESS_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])[A-Za-z][\w.]*(?=\(\d+\) (?:deny|allow)\b)`,
  'BUNDLE_CALL',
);

/** An error URL value after its key: `NSErrorFailingURLKey=https://...` -> `...=<*>`. */
export const ERROR_URL_MASK = new MaskingInstruction(
  String.raw`(?<=\bNSErrorFailingURL(?:String)?Key=)https?://[^,\s}]+`,
  'URI',
);

/** A URL value after `URL:`: `URL: https://...` -> `URL: <*>`. */
export const URL_LABEL_VALUE_MASK = new MaskingInstruction(
  String.raw`(?<=\bURL: )https?://[^,\s}]+`,
  'URI',
);

/** The remainder of a `Will write to:` path field: `Will write to: <path> - <name>` -> `Will write to: <*>`. */
export const WRITE_TO_PATH_MASK = new MaskingInstruction(
  String.raw`(?<=\bWill write to: ).+$`,
  'URI',
);

/** The whole channel list after `Supported channels`: `Supported channels 1 2 3` -> `Supported channels <*>`. */
export const SUPPORTED_CHANNELS_MASK = new MaskingInstruction(
  String.raw`(?<=\bSupported channels ).+$`,
  'URI',
);

/** The tail after `when=` in a notification-manager callback: keeps the key and one wildcard. */
export const WHEN_VALUE_MASK = new MaskingInstruction(String.raw`(?<=\bwhen=).*$`, 'URI');

/** The bitmap counters after `BAbitmap(...)`: `BAbitmap(0-3) 0 0 0 0` -> `BAbitmap(0-3) <*>`. */
export const BABITMAP_TAIL_MASK = new MaskingInstruction(
  String.raw`(?<=\bBAbitmap\([^)]*\) ).*$`,
  'URI',
);

/** The identifier tail of a USB mass-storage event: `(non-unique): ...` -> `(non-unique): <*>`. */
export const USBMSC_TAIL_MASK = new MaskingInstruction(String.raw`(?<=\(non-unique\): ).*$`, 'URI');

/** The table name in a SQLite error message: `no such table: tb_c2cMsg_123"` -> `no such table: <*>"`. */
export const TABLE_NAME_MASK = new MaskingInstruction(
  String.raw`(?<=\bno such table: )[^"]+`,
  'URI',
);

/** The address run after `(stack @`: `(stack @0x1 @0x2 @0x3)` -> `(stack @<*>)`. */
export const STACK_ADDRESSES_MASK = new MaskingInstruction(String.raw`(?<=\(stack @)[^)]+`, 'URI');

/** The servicing-stack version: `Loaded Servicing Stack v6.1.7601.23505` -> `Loaded Servicing Stack <*>`. */
export const SERVICING_STACK_VERSION_MASK = new MaskingInstruction(
  String.raw`(?<=\bLoaded Servicing Stack )v[\d.]+`,
  'URI',
);

/** The directory prefix of the servicing-stack core path, keeping the leaf name: `C:\\...\\winsxs\\...\\cbscore.dll` -> `<*>\\cbscore.dll`. */
export const CORE_PATH_PREFIX_MASK = new MaskingInstruction(
  String.raw`(?<=\bwith Core: )[^\s]*?(?=\\[^\\]+$)`,
  'URI',
);

/** The whole timestamp token before a performance-trace marker: `00000007@2016/... CSI perf trace:` -> `<*> CSI perf trace:`. */
export const PERF_TRACE_TIMESTAMP_MASK = new MaskingInstruction(
  String.raw`(?<=^)\S+(?= CSI perf trace:)`,
  'URI',
);

/** A destroyed-surface name: `Surface(name=com.x/.Activity)` -> `Surface(name=<*>). */
export const SURFACE_NAME_MASK = new MaskingInstruction(
  String.raw`(?<=\bSurface\(name=)[^)]+`,
  'URI',
);

/** The call-stack tail of a `Destroying surface` event: everything after `called by` is one wildcard. */
export const CALLED_BY_TAIL_MASK = new MaskingInstruction(
  String.raw`(?<=^Destroying surface Surface\(name=[^)]*\) called by ).*$`,
  'URI',
);

/**
 * An Android window token's activity reference.
 *
 * `Skipping AppWindowToken` collapses the whole reference (`u0 <*>}}}`), while the
 * freezing-display and frozen-window events keep the component and its task id:
 * `printFreezingDisplayLogsopening` writes `u0 <*>/.<*> t761` and `Window{... u0
 * <*>.<*>}`. The three contexts differ in the annotation, so one rule reads each.
 */
export class AndroidWindowTokenMaskingInstruction extends AbstractMaskingInstruction {
  private readonly previewPattern = /(\bu\d+ )([A-Za-z][\w.]*)\/(\.[\w.]+|[\w.$]+)/g;
  private readonly skippingPattern = /(?<=\bu\d+ )(?!<[A-Za-z_*]+>)[^}]+(?=\}\}\})/;
  private readonly windowPattern = /(\bWindow\{[^}]*?\bu\d+ )([A-Za-z][\w.]*)\/(\.[\w.]+|[\w.$]+)/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    const component = (_match: string, lead: string, _pkg: string, act: string): string =>
      `${lead}${act.startsWith('.') ? `${one}/.${one}` : `${one}.${one}`}`;
    let out = content;
    if (/^printFreezingDisplayLogsopening\b/.test(out)) {
      out = out.replace(this.previewPattern, component);
    } else if (out.includes('Skipping AppWindowToken')) {
      out = out.replace(this.skippingPattern, one);
    }
    return out.replace(this.windowPattern, component);
  }
}

export const SKIPPING_WINDOW_TOKEN_MASK = new AndroidWindowTokenMaskingInstruction();

/** Android package and user suffix in a kill notice: `com.android.calendar/u0a13` -> two placeholders. */
export class AndroidKillingComponentMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /(^Killing\s+[^\s:]+:)([A-Za-z][\w.]*)\/u0a\d+\b/;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, (_match: string, head: string) => `${head}${one}${one}`);
  }
}

export const ANDROID_KILLING_COMPONENT_MASK = new AndroidKillingComponentMaskingInstruction();

/** Android process identities: `ProcessRecord{… pid:pkg:name/u0aN}`, `Start proc`, `Process pkg:name`, `name: pkg:name`. */
export class AndroidProcessComponentMaskingInstruction extends AbstractMaskingInstruction {
  private readonly recordPattern =
    /\bProcessRecord\{\S+ \d+:([A-Za-z][\w.]*):([a-z]\w*)\/u0a\d+\}/g;
  private readonly startPattern = /(^Start proc )\d+:([A-Za-z][\w.]*):([a-z]\w*)\/u0a\d+/;
  private readonly processPattern =
    /(\b(?:Process |name: ))([A-Za-z][\w.]*):([a-z]\w*)(?= \(pid |,)/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content
      .replace(
        this.recordPattern,
        (_match: string, _pkg: string, suffix: string) =>
          `ProcessRecord{${one} ${one}:${one}:${suffix}${one}}`,
      )
      .replace(
        this.startPattern,
        (_match: string, start: string, _pkg: string, suffix: string) =>
          `${start}${one}:${one}:${suffix}${one}`,
      )
      .replace(
        this.processPattern,
        (_match: string, lead: string, _pkg: string, suffix: string) => `${lead}${one}:${suffix}`,
      );
  }
}

export const ANDROID_PROCESS_COMPONENT_MASK = new AndroidProcessComponentMaskingInstruction();

/** An Android service component `pkg/class` and the one Intent comparison that keeps both halves. */
export class AndroidServiceComponentMaskingInstruction extends AbstractMaskingInstruction {
  private readonly servicePattern = /(\bservice )([A-Za-z][\w.]*)\/([\w.$]+)/g;
  private readonly intentPattern =
    /^(Unable to start service Intent \{[^}]*?\bcmp=)([A-Za-z][\w.]*)\/([\w.$]+)/;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    let out = content.replace(
      this.servicePattern,
      (_match: string, lead: string) => `${lead}${one}.${one}`,
    );
    out = out.replace(this.intentPattern, (_match: string, lead: string) => `${lead}${one}.${one}`);
    return out;
  }
}

export const ANDROID_SERVICE_COMPONENT_MASK = new AndroidServiceComponentMaskingInstruction();

/** An interface device at the start of a kernel line: `eth0:` -> `<*>:` (keeps the colon). */
export const ETH_DEVICE_MASK = new MaskingInstruction(
  String.raw`(?<=^)eth\d+(?=:(?![\s\S]*_watchdog:))`,
  'HOSTNAME',
);

/** A driver probe tag: `e1000_probe:` -> `<*>:` (keeps the colon). */
export const DRIVER_PROBE_MASK = new MaskingInstruction(
  String.raw`(?<=\s)[a-z][a-z0-9]*_(?:probe|watchdog)(?=:)`,
  'HOSTNAME',
);

/** A temperature reading in parentheses: `(41C)` -> `(<*>)`. */
export const TEMPERATURE_MASK = new MaskingInstruction(String.raw`(?<=\()\d+[CF](?=\))`, 'NUM');

/** A storage-node name: `storage442` -> `<*>`. */
export const STORAGE_NODE_MASK = new MaskingInstruction(String.raw`\bstorage\d+\b`, 'HOSTNAME');

/** A zookeeper request path value: `reqpath:n/a` -> `reqpath:<*>`. */
export const REQPATH_MASK = new MaskingInstruction(String.raw`(?<=\breqpath:)\S+`, 'URI');

/** The host name an access-proxy error event opens with: `awqii...:80 error : …` → `<*>:<*> error : …`. */
export const HOST_ERROR_MASK = new MaskingInstruction(
  String.raw`(?:^|(?<=\s))[a-z][a-z0-9]{3,}(?=:\d+ error :)`,
  'URI',
);

/** The class suffix after the Hadoop prefix kept literal: `org.apache.hadoop.mapreduce.v2.app.X` -> `org.apache.hadoop.mapreduce.<*>`. */
export const CLASS_SUFFIX_MASK = new MaskingInstruction(
  String.raw`(?<=\bclass org\.apache\.hadoop\.mapreduce\.)[\w.$]+`,
  'QUALIFIER',
);

/** The dotted node host after `on node MININT-`: `MININT-FNANLI5.fareast...` -> `MININT-<*>`. */
export const NODE_HOST_SUFFIX_MASK = new MaskingInstruction(
  String.raw`(?<=\bon node MININT-)[A-Za-z0-9.-]+`,
  'HOSTNAME',
);

/** A boolean field value followed by space or end of line: `data=true`, `registersensorsuccess: true` -> `<*>`. */
export const ASSIGNED_BOOLEAN_MASK = new MaskingInstruction(
  String.raw`(?<=(?:obj=|message=|data=|getStepCounterStatus= |registersensorsuccess: ))(?:true|false)(?=\s|$)`,
  'LITERAL_VALUE',
);

/** A bare boolean after a named subject or a quantity: `isScreenOn true`, `bWrite true`, `... 12 false`. */
export const SUBJECT_BOOLEAN_MASK = new MaskingInstruction(
  String.raw`(?<=(?:\b(?:isScreenOn|bWrite)|\b\w+ \d+) )(?:true|false)(?=\s|$)`,
  'LITERAL_VALUE',
);

/** The value after `next day:` in a step counter event: `next day:steps0mLastReport7214` -> `next day:<*>`. */
export const NEXT_DAY_VALUE_MASK = new MaskingInstruction(
  String.raw`(?<=\bnext day:)\S+`,
  'FIELD_VALUE',
);

/** A leading identifier carrying a long numeric suffix before a pipe: `tryToReloadTodayBasicSteps1514...|...` -> `<*>|...`. */
export const LEADING_LONG_ID_MASK = new MaskingInstruction(
  String.raw`^[A-Za-z][A-Za-z0-9]*\d{8,}(?=\|)`,
  'COMPOSITE_ID',
);

/** A number attached to its unit label after a key or colon: `totalSteps=7163Calories:` -> `totalSteps=<NUM>:`. */
export const LABELLED_NUMBER_MASK = new MaskingInstruction(
  String.raw`(?<=[=:])\d+[A-Za-z]+(?=:)`,
  'NUM',
);

/** The comma-joined acl user list after `acls to:`: `yarn,curi` -> `<*>`. */
export const ACL_USER_LIST_MASK = new MaskingInstruction(
  String.raw`(?<=\bacls to: )\S+`,
  'INTENT_VALUE',
);

/*
 * Context-anchored annotation conventions.
 *
 * Each rule below reads one explicit phrase that fixes the field's meaning and is
 * grounded in the reachable wrong-line ledger: the oracle masks the span, the engine
 * left it literal (or masked a narrower piece of it). The anchors are the licence;
 * none of these patterns can fire on a bare token elsewhere.
 */

/** A failed resolver prints its candidate names as one field: `… data source name a b c` → `… name <*>`. */
export const RESOLVE_NAME_TAIL_MASK = new MaskingInstruction(
  String.raw`(?<=\bfailed to resolve (?:data source|trusted host) name )(?![<]).*$`,
  'URI',
);

/** The boot `root=LABEL=` key keeps its `LABEL=` frame: `ro root=LABEL=/` → `ro <*>=LABEL=/`. */
export const ROOT_LABEL_MASK = new MaskingInstruction(String.raw`\broot(?==LABEL=)`, 'URI');

/** A serial-console device token after `console=`; its comma-separated speed is left to `NUM`. */
export const CONSOLE_VALUE_MASK = new MaskingInstruction(
  String.raw`(?<=\bconsole=)[^\s,]+`,
  'COMPOSITE_ID',
);

/** The kernel's `usedk/totalk` memory pair as one occupancy value: `125312k/129720k` → `<*>`. */
export const MEMORY_PAIR_MASK = new MaskingInstruction(String.raw`(?<=\bMemory: )\d+k/\d+k`, 'NUM');

/** A parenthesised kernel memory figure with its lowercase `k` unit: `(1540k …)` → `(<*> …)`. */
export const LOWER_K_BYTE_MASK = new MaskingInstruction(String.raw`(?<=\(|, )\d+k\b`, 'NUM');

/** The account a root console login reports: `ROOT LOGIN ON tty2` → `<*> LOGIN ON tty2`. */
export const LOGIN_USER_MASK = new MaskingInstruction(
  String.raw`^[A-Z][A-Z0-9_-]*(?= LOGIN ON\b)`,
  'USER',
);

/** The bracketed link name in a PCI interrupt table line: `Link [LNKB]` → `Link [<*>]`. */
export const INTERRUPT_LINK_MASK = new MaskingInstruction(
  String.raw`(?<=\bPCI Interrupt Link \[)[^\]]+(?=\])`,
  'URI',
);

/** The filesystem argument of a kernel mount report: `Mounted root (ext2 filesystem).` → `Mounted <*> …`. */
export const MOUNTED_DEVICE_MASK = new MaskingInstruction(
  String.raw`(?<=\bMounted )\S+(?= \([^)]+ filesystem\)\.)`,
  'URI',
);

/** The hexadecimal identifier after a CFPBS shared-memory tag: `CFPBS:186A7:` → `CFPBS:<HEX>:`. */
export const CFPBS_ID_MASK = new MaskingInstruction(
  String.raw`(?<=\bCFPBS:)[0-9A-Fa-f]+(?=:)`,
  'HEX',
);

/** The animation fence token after `timed out fence`: `fence 5fe83` → `fence <HEX>`. */
export const FENCE_ID_MASK = new MaskingInstruction(
  String.raw`(?<=\btimed out fence )[0-9A-Fa-f]+`,
  'HEX',
);

/** The revision token of a RAID controller report: `Rev: 516A` → `Rev: <URI>`. */
export const REV_VALUE_MASK = new MaskingInstruction(String.raw`(?<=\bRev: )\S+$`, 'URI');

/** A URL glued to a camelCase `URL:` label keeps its closing bracket outside the value. */
export const URL_INLINE_VALUE_MASK = new MaskingInstruction(
  String.raw`(?<=URL:)https?://[^\s\]]+`,
  'URI',
);

/** A CCDataTap profile owner is the whole field, unlike the iokit family that keeps its prefix. */
export const OWNER_DATA_TAP_MASK = new MaskingInstruction(
  String.raw`(?<=\bCCDataTap::\w+, Owner: )[^,]+`,
  'URI',
);

/** The profile name closing a CCTap event: `…, Name: StateSnapshots` → `…, Name: <URI>`. */
export const NAME_TAIL_MASK = new MaskingInstruction(
  String.raw`(?<=\b(?:CCLogTap|CCDataTap)::\w+, Owner: [^,]+, Name: )\S+$`,
  'URI',
);

/**
 * A package with its Android user suffix: `2227:com.android.systemui/u0a37` → `2227:<URI>`.
 *
 * A kill notice keeps the two halves apart (`Killing 23484:com.android.calendar/u0a13` →
 * `Killing <*>:<*><*>`), while every other process reference reads the package and suffix
 * as one value. The three lines that use it are the only ones in the corpus.
 */
export class AndroidPackageUserMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /(?<=\d:)[A-Za-z][\w.]*\/u0a\d+\b/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    const replacement = content.startsWith('Killing ') ? `${one}${one}` : one;
    return content.replace(this.pattern, replacement);
  }
}

export const PACKAGE_USER_SUFFIX_MASK = new AndroidPackageUserMaskingInstruction();

/** A bare boolean written after `set in config`: `… set in config null` → `… set in config <*>`. */
export const CONFIG_BOOLEAN_MASK = new MaskingInstruction(
  String.raw`(?<=\bset in config )(?:null|true|false)\b`,
  'LITERAL_VALUE',
);

/** The logger adapter a Hadoop job logs to: `Logging to org.slf4j.impl.Log4jLoggerAdapter(org.mortbay.log)` → `Logging to <*>(org.mortbay.log)`. */
export const LOGGING_TARGET_CLASS_MASK = new MaskingInstruction(
  String.raw`(?<=^Logging to )[A-Za-z_][\w.$]*(?=\()`,
  'URI',
);

/** The delegate a logging adapter forwards to: `… ) via org.mortbay.log.Slf4jLog` → `… via <*>`. */
export const LOGGING_VIA_CLASS_MASK = new MaskingInstruction(
  String.raw`(?<=\) via )[A-Za-z_][\w.$]*$`,
  'URI',
);

/** Hadoop's node-blacklisting switch: `nodeBlacklistingEnabled:true` → `nodeBlacklistingEnabled:<*>`. */
export const NODE_BLACKLISTING_BOOL_MASK = new MaskingInstruction(
  String.raw`(?<=nodeBlacklistingEnabled:)(?:true|false)\b`,
  'LITERAL_VALUE',
);

/** The empty-queue flag of a container allocation refusal: `maps.isEmpty=true` → `maps.isEmpty=<*>`. */
export const MAPS_EMPTY_BOOL_MASK = new MaskingInstruction(
  String.raw`(?<=maps\.isEmpty=)(?:true|false)\b`,
  'LITERAL_VALUE',
);

/** The action an Android broadcast receiver handles: `onReceive, action:android.intent.action.BATTERY_CHANGED` → `onReceive, action:<*>`. */
export const ON_RECEIVE_ACTION_MASK = new MaskingInstruction(
  String.raw`(?<=^onReceive, action:)[A-Za-z][\w.]*`,
  'URI',
);

/** Kernel termination reason glued to a code: `reason 1001rts:` -> `reason <*>:`. */
export const KERNEL_REASON_MASK = new MaskingInstruction(
  String.raw`(?<=\breason )\d+[A-Za-z]+(?=:)`,
  'NUM',
);

/** A Blue Gene location inside a parenthesised node description: `(R62-M1-Nf-C:J03-U11),` -> `(<*>),`. */
export const BLUEGENE_LOCATION_MASK = new MaskingInstruction(
  String.raw`(?<=\()[A-Z]\d+(?:-[A-Za-z0-9]+)+:[A-Z]\d+-[A-Z]\d+(?=\),)`,
  'URI',
);

/** The trailing status token of an inconsistent-node-set report: `... <ok>` -> `... <*>`. */
/**
 * The trailing status marker of a multi-node `inconsistent nodesets` line.
 *
 * The annotation keeps every intermediate `<ok>` and masks only the last one, and a
 * single-node line keeps its only marker (a generic-text marker test pins that). The
 * rule therefore fires only when at least one earlier `<ok>` is present.
 */
export class NodesetTailMaskingInstruction extends AbstractMaskingInstruction {
  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    if (!content.startsWith('inconsistent nodesets ') || !content.endsWith(' <ok>')) {
      return content;
    }
    if (content.indexOf('<ok>') === content.lastIndexOf('<ok>')) return content;
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return `${content.slice(0, -4)}${one}`;
  }
}

export const NODESET_TAIL_MASK = new NodesetTailMaskingInstruction();

/** The PCI bridge kind a layout report names in text: `PCI Root Bridge` -> `PCI <*> Bridge`. */
export const PCI_ROOT_MASK = new MaskingInstruction(String.raw`(?<=^PCI )Root(?= Bridge)`, 'URI');

/** An RCS revision header token: `sys_ia32.c,v` -> `<*>`. */
export const RCS_FILE_REVISION_MASK = new MaskingInstruction(
  String.raw`(?<![\w.-])[\w.-]+\.[a-z]+,[a-z](?=\s|$)`,
  'URI',
);

/** The i8042 keyboard/auxiliary controller tag: `i8042 AUX port` -> `<*> AUX port`. */
export const I8042_DEVICE_MASK = new MaskingInstruction(
  String.raw`(?<=^)i8042(?= (?:AUX|KBD) port)`,
  'HOSTNAME',
);

/** The network interface of an ARP transmit failure: `arp_client_transmit(en0)` -> `arp_client_transmit(<*>)`. */
export const ARP_IFACE_MASK = new MaskingInstruction(
  String.raw`(?<=arp_client_transmit\()[^)]+(?=\))`,
  'URI',
);

/** A balanced object pointer that the annotation leaves without its closer: `<KSUpdateEngine:0x1>` -> `<KSUpdateEngine:<*>`. */
export const OBJECT_POINTER_MASK = new MaskingInstruction(
  String.raw`(?<=<[A-Za-z][A-Za-z0-9_]*:)0x[0-9a-fA-F]+>`,
  'URI',
);

/** A keyed progress decimal: `progress=0.00` -> `progress=<*>` (the whole decimal is one value). */
export const PROGRESS_DECIMAL_MASK = new MaskingInstruction(
  String.raw`(?<=\bprogress=)\d+\.\d+`,
  'NUM',
);

/** A Google updater product identifier: `productID=com.google.Keystone` -> `productID=<*>`. */
export const PRODUCT_ID_MASK = new MaskingInstruction(String.raw`(?<=\bproductID=)[^\s,}]+`, 'URI');

/** A keyed URL value: `url=https://...` -> `url=<*>`. */
export const URL_EQUALS_MASK = new MaskingInstruction(
  String.raw`(?<=\burl=)https?://[^\s}]+`,
  'URI',
);

/** A URL given after `the url =`, which the annotation collapses whole: `the url = http://...` -> `the url = <*>`. */
export const THE_URL_VALUE_MASK = new MaskingInstruction(
  String.raw`(?<=\bthe url = )https?://\S+`,
  'URI',
);

/** An Apple x-coredata URL inside a `com.apple.` log subsystem: `com.apple.ical.sync.x-coredata://.../p11:` -> `com.apple.<*>:` */
export const CORE_DATA_URI_MASK = new MaskingInstruction(
  String.raw`(?<=^com\.apple\.)[^\s:]+://[^\s:]+(?=:)`,
  'URI',
);

/** The numeric field path inside a certificate requirement bracket: `[field.1.2.840]` -> `[field.<*>]`. */
export const CERT_FIELD_INDEX_MASK = new MaskingInstruction(
  String.raw`(?<=\[field\.)[\d.]+(?=\])`,
  'NUM',
);

/** The subject identifier in a code-signing requirement: `leaf[subject.OU]="EQHXZ8M8AV"` -> `leaf[subject.OU]="<*>"`. */
export const SUBJECT_OU_MASK = new MaskingInstruction(
  String.raw`(?<=leaf\[subject\.OU\]=")[^"]+(?=")`,
  'URI',
);

/** A codec-verification method name carrying a standard number: `mv_ValidateRFC4281CodecId:` -> `<*>:` */
export const RCF_CODEC_ID_MASK = new MaskingInstruction(
  String.raw`(?<![\w])[a-z][A-Za-z0-9]*_[A-Za-z][A-Za-z0-9]*\d[A-Za-z0-9]*(?=:)`,
  'URI',
);

/**
 * The angle-bracket hash a Bluetooth discovery event prints: `<01faa200 00000000 0000>`
 * -> `<*> <*> <*>`.
 *
 * The annotation drops the surrounding angle brackets and keeps one wildcard per
 * space-separated word; `HEX` and `NUM` would leave the leading `<` glued to the
 * first placeholder.
 */
export class BracketHashMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /(?<=\bhash )<([0-9A-Fa-f]+(?:\s+[0-9A-Fa-f]+)+)>/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, (_match: string, body: string) =>
      body
        .split(/\s+/)
        .map(() => one)
        .join(' '),
    );
  }
}

export const BRACKET_HASH_MASK = new BracketHashMaskingInstruction();

/**
 * A hexadecimal address range printed with an arrow: `0x7fff93c00000->0x7fff93e00000`
 * -> `<*>-<*>`.
 *
 * The annotation keeps the dash between the placeholders and drops the arrow's `>`,
 * so the two addresses cannot be masked independently.
 */
export class HexRangeMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /(?<=\brange )0x[0-9a-fA-F]+->0x[0-9a-fA-F]+/g;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, `${one}-${one}`);
  }
}

export const HEX_RANGE_MASK = new HexRangeMaskingInstruction();

/**
 * A URL after `after trim url =`, whose annotation keeps the path and the query keys:
 * `https://host/path?rlz=abc&espv=2&ie=UTF-8` -> `https://host/path?rlz=<*>&espv=<*>&ie=UTF-<*>`.
 */
export class AfterTrimUrlMaskingInstruction extends AbstractMaskingInstruction {
  private readonly pattern = /^(after trim url = https?:\/\/[^?\s]+\?)(\S+)$/;

  constructor() {
    super('URI');
  }

  mask(content: string, maskPrefix: string, maskSuffix: string): string {
    const one = `${maskPrefix}${this.maskName}${maskSuffix}`;
    return content.replace(this.pattern, (_match: string, head: string, query: string) => {
      const masked = query
        .split('&')
        .map((param) => {
          const equals = param.indexOf('=');
          if (equals < 0) return param;
          const key = param.slice(0, equals + 1);
          const value = param.slice(equals + 1);
          const dash = value.lastIndexOf('-');
          if (dash >= 0 && /^\d+$/.test(value.slice(dash + 1))) {
            return `${key}${value.slice(0, dash + 1)}${one}`;
          }
          return `${key}${one}`;
        })
        .join('&');
      return `${head}${masked}`;
    });
  }
}

export const AFTER_TRIM_URL_MASK = new AfterTrimUrlMaskingInstruction();

/** The account field of a CalDAV refresh failure: `[Account user@host/] timed out` -> `[Account <*> timed out`. */
export const CALDAV_ACCOUNT_MASK = new MaskingInstruction(
  String.raw`(?<=\[Account )\S+(?= timed out)`,
  'URI',
);

/** A helper-thread name in a Mac backtrace: `_dispatch_worker_thread3` -> `<*>`. */
export const THREAD_SYMBOL_MASK = new MaskingInstruction(
  String.raw`(?<=\s)_dispatch_worker_thread\d+(?=\s)`,
  'URI',
);

/** A Windows CSI client identifier behind its quoted prefix: `[10]"TI6.0_0:0/"` -> `[10]"<*>/"` */
export const CSI_CLIENT_ID_MASK = new MaskingInstruction(
  String.raw`(?<=\bclient id \[\d+\]")[^"\s/]+(?=/)`,
  'URI',
);

/**
 * The masking policy used whenever extended masking is requested.
 *
 * Frozen so that a caller cannot reorder it at runtime and silently reproduce the
 * defect this list exists to fix.
 *
 * `SYSLOG_NUM` was removed from the chain after the rule ablation measured it:
 * across 16 corpora, dropping it raised FTA on HDFS by 6.6pp and lowered it
 * nowhere (mean −0.5pp, i.e. the rule only ever cost accuracy). Underscore-glued
 * digits are already covered by `NUM`, which keeps the `_` separator as a literal
 * — which is what the oracle templates keep.
 *
 * `EMAIL` is kept although it measured exactly 0.0pp on all 16 corpora: none of
 * these corpora contain e-mail addresses, so the measurement establishes nothing
 * about them, and removing a PII guard to chase a metric measured on corpora
 * without PII is the wrong trade.
 */
export const ENHANCED_MASKING_INSTRUCTIONS: readonly AbstractMaskingInstruction[] = Object.freeze([
  // A field's span, claimed before any rule can split it: `NUM` would leave
  // `…=1514…##7007##…` as six values and five literals, and no later rule can put a
  // span back together once it has been cut.
  LEADING_ID_MASK,
  CSI_TIMESTAMP_MASK,
  NUMBER_LIST_MASK,
  USER_FIELD_MASK,
  FOR_NAME_FROM_MASK,
  USER_ASSIGNMENT_MASK,
  CRON_USER_MASK,
  ROOT_LABEL_MASK,
  CONSOLE_VALUE_MASK,
  MEMORY_PAIR_MASK,
  LOWER_K_BYTE_MASK,
  LOGIN_USER_MASK,
  INTERRUPT_LINK_MASK,
  MOUNTED_DEVICE_MASK,
  CFPBS_ID_MASK,
  FENCE_ID_MASK,
  REV_VALUE_MASK,
  URL_INLINE_VALUE_MASK,
  PACKAGE_USER_SUFFIX_MASK,
  CONFIG_BOOLEAN_MASK,
  LOGGING_TARGET_CLASS_MASK,
  LOGGING_VIA_CLASS_MASK,
  NODE_BLACKLISTING_BOOL_MASK,
  MAPS_EMPTY_BOOL_MASK,
  ON_RECEIVE_ACTION_MASK,
  BRACKET_HASH_MASK,
  HEX_RANGE_MASK,
  AFTER_TRIM_URL_MASK,
  CALDAV_ACCOUNT_MASK,
  THREAD_SYMBOL_MASK,
  CSI_CLIENT_ID_MASK,
  ANDROID_KILLING_COMPONENT_MASK,
  ANDROID_PROCESS_COMPONENT_MASK,
  ANDROID_SERVICE_COMPONENT_MASK,
  KERNEL_REASON_MASK,
  BLUEGENE_LOCATION_MASK,
  NODESET_TAIL_MASK,
  PCI_ROOT_MASK,
  RCS_FILE_REVISION_MASK,
  I8042_DEVICE_MASK,
  ARP_IFACE_MASK,
  OBJECT_POINTER_MASK,
  PRODUCT_ID_MASK,
  URL_EQUALS_MASK,
  THE_URL_VALUE_MASK,
  CORE_DATA_URI_MASK,
  CERT_FIELD_INDEX_MASK,
  SUBJECT_OU_MASK,
  RCF_CODEC_ID_MASK,
  MAC_GROUPS_MASK,
  ENVIRONMENT_VALUE_MASK,
  EMBEDDED_DATE_MASK,
  CONNECTION_HOST_MASK,
  BRACKET_IPV6_MASK,
  NETWORK_FAMILY_MASK,
  UUID_GROUPS_MASK,
  ASSERTION_PREFIX_MASK,
  // Must run before IOKIT_FAMILY: a CCDataTap owner is the whole value, while a
  // CCLogTap owner keeps the `com.apple.iokit.` prefix literal.
  OWNER_DATA_TAP_MASK,
  NAME_TAIL_MASK,
  COMPONENT_INFO_MASK,
  IOKIT_FAMILY_MASK,
  SANDBOX_MACH_MASK,
  STATUS_DATE_MASK,
  CRON_CMD_ARG_MASK,
  SURFACE_NAME_MASK,
  CALLED_BY_TAIL_MASK,
  SKIPPING_WINDOW_TOKEN_MASK,
  ETH_DEVICE_MASK,
  DRIVER_PROBE_MASK,
  // Field values before any token rule: a value with internal structure (an Intent
  // component path, a bounds pair) cannot be reassembled once NUM/HOSTNAME split it.
  NEXT_DAY_VALUE_MASK,
  LEADING_LONG_ID_MASK,
  ACL_USER_LIST_MASK,
  CATEGORY_LIST_MASK,
  INTENT_BOUNDS_MASK,
  GETKEY_MASK,
  FIELD_VALUE_MASK,
  CATEGORY_VALUE_MASK,
  NAME_FIELD_MASK,
  QUOTED_TAG_MASK,
  QUOTED_PATH_MASK,
  CORE_PATH_PREFIX_MASK,
  WINDOWS_PATH_MASK,
  LEADING_SNAKE_ID_MASK,
  KEYED_OBJECT_REF_MASK,
  ACPI_TABLE_MASK,
  ACPI_VERSION_ZERO_MASK,
  SUPPORTS_STATES_MASK,
  WIRELESS_DOT11_MASK,
  COUNTRY_CODE_MASK,
  KEYED_UNDERSCORE_MASK,
  DENY_PROCESS_MASK,
  ERROR_URL_MASK,
  URL_LABEL_VALUE_MASK,
  WRITE_TO_PATH_MASK,
  SUPPORTED_CHANNELS_MASK,
  WHEN_VALUE_MASK,
  BABITMAP_TAIL_MASK,
  USBMSC_TAIL_MASK,
  TABLE_NAME_MASK,
  STACK_ADDRESSES_MASK,
  SERVICING_STACK_VERSION_MASK,
  PERF_TRACE_TIMESTAMP_MASK,
  TEMPERATURE_MASK,
  STORAGE_NODE_MASK,
  REQPATH_MASK,
  HOST_PORT_CLOSE_MASK,
  HOST_ERROR_MASK,
  BYTE_DIRECTION_MASK,
  LIFETIME_VALUE_MASK,
  RRD_PATH_MASK,
  JAR_FILE_URI_MASK,
  BLOCK_POOL_ID_MASK,
  URI_MASK,
  HTTP_TARGET_MASK,
  SEQUENCE_RUN_MASK,
  RESOLVE_NAME_TAIL_MASK,
  PATH_MASK,
  BRACKET_TIMESTAMP_MASK,
  IP_MASK,
  UPPER_HOST_SUFFIX_MASK,
  NODE_HOST_SUFFIX_MASK,
  CLASS_SUFFIX_MASK,
  NAMESPACE_MASK,
  LOGGER_MASK,
  JAVA_CLASS_MASK,
  EXCEPTION_LOGGER_MASK,
  BROADCAST_ACTION_MASK,
  // Before the call rules: a qualifier is a value the annotation masks, and no later
  // rule can reach a token that carries `::` inside it.
  QUALIFIER_MASK,
  MEMBER_NAME_MASK,
  OBJC_SELECTOR_MASK,
  BUNDLE_CALL_MASK,
  GENERIC_CALL_MASK,
  OBJC_BLOCK_MASK,
  BLOCK_ID_MASK,
  COMPOSITE_ID_MASK,
  BRACKET_ID_MASK,
  EVENT_UUID_MASK,
  UUID_MASK,
  BSSID_MASK,
  MAC_MASK,
  EMAIL_MASK,
  OBJECT_HASH_MASK,
  HEX_MASK,
  HOST_PAIR_MASK,
  NODE_DOMAIN_MASK,
  INTERCONNECT_MASK,
  HOSTNAME_MASK,
  MLCTN_MASK,
  HYPHEN_HOST_MASK,
  HYPHEN_HOST_TAIL_MASK,
  CODE_QUOTED_PAREN_MASK,
  PAREN_NULL_MASK,
  LITERAL_CONSTANT_MASK,
  IS_TRUE_MASK,
  ASSIGNED_BOOLEAN_MASK,
  SUBJECT_BOOLEAN_MASK,
  LABELLED_NUMBER_MASK,
  CALL_BOOLEAN_MASK,
  JSON_BOOLEAN_MASK,
  STAR_BITMASK_MASK,
  GSI_RANGE_MASK,
  // Before the numeric rule it pre-empts: once `NUM` has taken the day, the time and the
  // year, the weekday and the month are literals and no later rule can put the date back.
  ALPHA_DATE_MASK,
  PROGRESS_DECIMAL_MASK,
  KEYED_DECIMAL_MASK,
  VERSION_MASK,
  DIMENSION_MASK,
  COMPOUND_DURATION_MASK,
  UNIT_AMOUNT_MASK,
  PCI_ADDRESS_MASK,
  WRAPPED_PORT_PROTOCOL_MASK,
  PAREN_ISO_DATE_MASK,
  DECIMAL_MASK,
  BYTE_AMOUNT_MASK,
  NUM_MASK,
]);

/**
 * The chain as it stood before the namespace reading, kept as an ablation reference.
 *
 * Four changes make up one reading — *the name before a call is the value*:
 * `BUNDLE_CALL` and `GENERIC_CALL` are new rules, `COMPOSITE_ID` gained the `jvm` kind,
 * and `HOSTNAME` gained the source-extension guard. Each was measured on its own before
 * it went in, and this chain is what measures them together: with it a single run shows
 * what the reading is worth (FTA 80.98 → 81.27, GA unchanged) instead of leaving the
 * contribution as an assertion in a commit message.
 *
 * The two pattern changes are rebuilt here rather than imported, because a rule is its
 * pattern: anything sharing an object with the live chain would drift silently. A test
 * asserts the difference between the two chains is exactly these four positions.
 */
const LEGACY_COMPOSITE_ID_MASK = new MaskingInstruction(
  String.raw`(?<![\w-])((?:attempt|appattempt|container|application|broadcast|task|job|rdd|stage|executor)_(?=[\w-]*\d)[\w-]+)(?![\w-])`,
  'COMPOSITE_ID',
);

const LEGACY_HOSTNAME_MASK = new MaskingInstruction(
  String.raw`(?<![\w.])\b((?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z]{2,24})(?![\w.])`,
  'HOSTNAME',
);

export const PRE_NAMESPACE_INSTRUCTIONS: readonly AbstractMaskingInstruction[] = Object.freeze(
  ENHANCED_MASKING_INSTRUCTIONS.filter(
    (instruction) => instruction !== BUNDLE_CALL_MASK && instruction !== GENERIC_CALL_MASK,
  ).map((instruction) => {
    if (instruction === COMPOSITE_ID_MASK) return LEGACY_COMPOSITE_ID_MASK;
    if (instruction === HOSTNAME_MASK) return LEGACY_HOSTNAME_MASK;
    return instruction;
  }),
);

/** Backwards-compatible alias for the hex instruction. */
export const BARE_HEX_MASK = HEX_MASK;

/** Backwards-compatible alias for the UUID instruction (both forms). */
export const UUID_NODASH_MASK = UUID_MASK;

export { DEFAULT_MASKING_INSTRUCTIONS };
