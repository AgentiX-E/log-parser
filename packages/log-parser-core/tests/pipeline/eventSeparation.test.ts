/**
 * Event separation — one wildcard, several events.
 *
 * A cluster is built by similarity, and one differing token out of nine is 0.89: above
 * any threshold that still merges what should be merged. So statements that differ only
 * in one literal land in the same cluster, and Drain wildcards the literal that tells
 * them apart. These tests pin the rule that puts it back, and — more importantly — the
 * three conditions that keep it from splitting a value in two.
 */
import { describe, it, expect } from 'vitest';
import { LogParserPipeline } from '../../src/pipeline/LogParserPipeline.js';

const REQUEST = (method: string, path: string, status: number): string =>
  `10.11.10.1 "${method} /v2/aaa/servers/detail${path} HTTP/1.1" status: ${status} len: 1893 time: 0.2`;

function pipeline(enabled = true): LogParserPipeline {
  return new LogParserPipeline({
    drain: { simTh: 0.7, depth: 4, maxChildren: 100 },
    layers: { dataPlane: { eventSeparation: { enabled } } },
  });
}

describe('LogParserPipeline — event separation', () => {
  it('keeps the literal one wildcard was standing for', () => {
    const lines = [
      ...Array.from({ length: 6 }, () => REQUEST('GET', '', 200)),
      ...Array.from({ length: 4 }, () => REQUEST('POST', '?all=true', 200)),
      ...Array.from({ length: 4 }, () => REQUEST('DELETE', '/extra', 204)),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(REQUEST('GET', '', 200))?.abstractTemplate).toContain('"GET');
    expect(run.match(REQUEST('POST', '?all=true', 200))?.abstractTemplate).toContain('"POST');
    expect(run.match(REQUEST('DELETE', '/extra', 204))?.abstractTemplate).toContain('"DELETE');
  });

  it('leaves the cluster alone when separation is switched off', () => {
    const lines = [
      ...Array.from({ length: 6 }, () => REQUEST('GET', '', 200)),
      ...Array.from({ length: 4 }, () => REQUEST('POST', '?all=true', 200)),
    ];
    const run = pipeline(false);
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(REQUEST('GET', '', 200))?.abstractTemplate).not.toContain('"GET');
  });

  it('refuses a position whose values belong to a key', () => {
    const lines = ['A', 'B', 'C'].flatMap((type) =>
      Array.from(
        { length: 4 },
        (_unused, index) => `Processing the event EventType: TYPE_${type} at ${index}`,
      ),
    );
    const run = pipeline();
    run.parseBatch(lines);

    // `EventType: TYPE_A` is a value of a key, and the annotation wildcards it.
    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('<*>');
  });

  it('refuses a position that is not the only one varying', () => {
    const lines = Array.from(
      { length: 8 },
      (_unused, index) => `task ${index % 2} step ${index} done`,
    );
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('separates on the one closed vocabulary when the other varying position is open', () => {
    // The OpenSSH shape: one method per line, one user name per line. The user name has 52
    // spellings — a value — while the method is a two-word vocabulary, so the method is the
    // only position that can be a discriminator.
    const log = (method: string, user: string): string =>
      `Failed ${method} for invalid user ${user} from 10.0.0.7 port 52311 ssh2`;
    const users = Array.from({ length: 12 }, (_unused, index) => `user${index}`);
    const lines = [...users.map((user) => log('password', user)), log('none', 'user0')];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(log('password', 'user3'))?.abstractTemplate).toContain('Failed password');
    expect(run.match(log('none', 'user0'))?.abstractTemplate).toContain('Failed none');
  });

  it('refuses a vocabulary too wide to be a discriminator', () => {
    const lines = Array.from({ length: 20 }, (_unused, index) => `shard ${index} replied ok`);
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('refuses a value that does not repeat enough to be trusted', () => {
    const lines = [
      ...Array.from({ length: 8 }, () => 'shard a replied ok'),
      'shard b replied ok',
      'shard c replied ok',
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('separates a closed vocabulary of digit-bearing names below the minority floor', () => {
    // The HPC shape: one event per network interface, and the rare interface has two
    // lines. Device names are text the event names, not a value distribution.
    const line = (iface: string): string =>
      `NIFF: node node-129 has detected an available network connection on network 10.128.0.0 via interface ${iface}`;
    const lines = [
      ...Array.from({ length: 6 }, () => line('ee0')),
      ...Array.from({ length: 5 }, () => line('alt0')),
      ...Array.from({ length: 2 }, () => line('scip0')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('ee0'))?.abstractTemplate).toContain('interface ee0');
    expect(run.match(line('scip0'))?.abstractTemplate).toContain('interface scip0');
  });

  it('keeps a keyed skeleton word that carries numeric placeholders', () => {
    // Mac's CCFile capture notices: the reason kind names the event while the counters
    // beside it are values. The annotation keeps every kind word.
    const reason = (kind: string): string =>
      `CCFile::captureLog Received Capture notice id: 1498928900.759059, reason = ${kind}:sts:5_rsn:0`;
    const lines = [
      ...Array.from({ length: 5 }, () => reason('AuthFail')),
      ...Array.from({ length: 2 }, () => reason('AssocFail')),
      ...Array.from({ length: 2 }, () => reason('DeauthInd')),
      reason('RoamFail'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('AuthFail:sts:<*>_rsn:<*>');
    expect(run.match(lines[9]!)?.abstractTemplate).toContain('RoamFail:sts:<*>_rsn:<*>');
  });

  it('separates a named symbol pair with a trailing placeholder', () => {
    const line = (symbol: string): string => `thread worker pool handles ${symbol}.7 active now`;
    const lines = [
      ...Array.from({ length: 4 }, () => line('__tcp_connection_tls_session_handle_read_error')),
      line('__tcp_connection_handle_read_block_invoke'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain(
      '__tcp_connection_tls_session_handle_read_error.<*> active now',
    );
    expect(run.match(lines[4]!)?.abstractTemplate).toContain(
      '__tcp_connection_handle_read_block_invoke.<*> active now',
    );
  });

  it('can be switched off, which is how its gain is priced', () => {
    const line = (iface: string): string =>
      `NIFF: node node-129 has detected an available network connection on network 10.128.0.0 via interface ${iface}`;
    const lines = [
      ...Array.from({ length: 6 }, () => line('ee0')),
      ...Array.from({ length: 5 }, () => line('alt0')),
      ...Array.from({ length: 2 }, () => line('scip0')),
    ];
    const run = new LogParserPipeline({
      drain: { simTh: 0.7, depth: 4, maxChildren: 100 },
      layers: { dataPlane: { eventSeparation: { enabled: true, digitVocabulary: false } } },
    });
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(line('ee0'))?.abstractTemplate).toContain('interface <*>');
  });

  it('separates a keyed vocabulary when every spelling is a bracket frame', () => {
    // Mac's WoW switch: the key names the field and the value is a typed frame
    // `WWEN[disable]` / `WWEN[enable]`; the annotation keeps the spelling literal.
    const line = (mode: string): string =>
      `ARPT: 620702.879952: AirPort_Brcm43xx::platformWoWEnable: WWEN[${mode}]`;
    const lines = [
      ...Array.from({ length: 6 }, () => line('disable')),
      ...Array.from({ length: 6 }, () => line('enable')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('disable'))?.abstractTemplate).toContain('WWEN[disable]');
    expect(run.match(line('enable'))?.abstractTemplate).toContain('WWEN[enable]');
  });

  it('refuses a keyed plain-word vocabulary of two spellings', () => {
    const line = (kind: string): string => `event EventType: ${kind} channel alpha beta gamma`;
    const lines = [
      ...Array.from({ length: 6 }, () => line('CONTAINER_START')),
      ...Array.from({ length: 6 }, () => line('CONTAINER_STOP')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(line('CONTAINER_START'))?.abstractTemplate).toContain('EventType: <*>');
  });

  it('refuses a keyed vocabulary where only one spelling is a bracket frame', () => {
    const line = (kind: string): string =>
      `ARPT: 620702.879952: AirPort_Brcm43xx::platformWoWEnable: ${kind}`;
    const lines = [
      ...Array.from({ length: 6 }, () => line('WWEN[disable]')),
      ...Array.from({ length: 6 }, () => line('WWEN_off')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('can switch the keyed bracket frame off, which is how its gain is priced', () => {
    const line = (mode: string): string =>
      `ARPT: 620702.879952: AirPort_Brcm43xx::platformWoWEnable: WWEN[${mode}]`;
    const lines = [
      ...Array.from({ length: 6 }, () => line('disable')),
      ...Array.from({ length: 6 }, () => line('enable')),
    ];
    const run = new LogParserPipeline({
      drain: { simTh: 0.7, depth: 4, maxChildren: 100 },
      layers: { dataPlane: { eventSeparation: { enabled: true, keyedBracketFrame: false } } },
    });
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(line('disable'))?.abstractTemplate).toContain('<*>');
  });

  it('keeps the floor for digit-leading quantities below the minority floor', () => {
    // The Zookeeper shape: `10000ms` and `20000ms` are measurements, not names.
    const line = (ms: number): string => `Expiring session 0x1, timeout of ${ms}ms exceeded`;
    const lines = [
      ...Array.from({ length: 6 }, () => line(10000)),
      ...Array.from({ length: 2 }, () => line(20000)),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(line(10000))?.abstractTemplate).toContain('timeout of <*>');
  });

  it('keeps the floor for a digit-bearing name seen only once', () => {
    const line = (iface: string): string =>
      `NIFF: node node-129 has detected an available network connection on network 10.128.0.0 via interface ${iface}`;
    const lines = [
      ...Array.from({ length: 6 }, () => line('ee0')),
      ...Array.from({ length: 5 }, () => line('alt0')),
      line('scip0'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('separates on one value that is seen once, because one line is not evidence', () => {
    // The Windows shape: 608 lines name one client, one line names another. The floor
    // exists to stop a *distribution* being called a discriminator; a single sighting is
    // the opposite of a distribution, and refusing it costs every other line its
    // literal.
    const lines = [
      ...Array.from(
        { length: 12 },
        () => 'Session: 3f2a_1 initialized by client WindowsUpdateAgent.',
      ),
      'Session: 3f2a_1 initialized by client SPP.',
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('WindowsUpdateAgent.');
    expect(run.match(lines[12]!)?.abstractTemplate).toContain(' SPP.');
  });

  it('still refuses a value seen twice, which is a distribution and not an outlier', () => {
    // One singleton is admissible; a value with a peer is not. `shard b` twice is a
    // small vocabulary the log really uses, and splitting there costs the eight lines
    // that agree.
    const lines = [
      ...Array.from({ length: 8 }, () => 'shard a replied ok'),
      ...Array.from({ length: 2 }, () => 'shard b replied ok'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('keeps the wildcard for a spelling the cluster never showed', () => {
    const lines = [
      ...Array.from({ length: 5 }, () => REQUEST('GET', '', 200)),
      ...Array.from({ length: 5 }, () => REQUEST('POST', '?all=true', 200)),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    // A method the cluster never held is still a wildcard: widening, not guessing.
    const unseen = run.match(REQUEST('PATCH', '', 200))?.abstractTemplate ?? '';
    expect(unseen).not.toContain('"PATCH');
  });

  it('is idempotent, so a second batch does not split again', () => {
    const lines = [
      ...Array.from({ length: 5 }, () => REQUEST('GET', '', 200)),
      ...Array.from({ length: 5 }, () => REQUEST('POST', '?all=true', 200)),
    ];
    const run = pipeline();
    run.parseBatch(lines);
    const first = run.match(lines[0]!)?.abstractTemplate;
    run.parseBatch(lines);
    expect(run.match(lines[0]!)?.abstractTemplate).toBe(first);
  });
});

describe('LogParserPipeline — what makes a rare spelling a second event', () => {
  const OPEN = (target: string, protocol: string): string =>
    `${target} open through proxy proxy.example.com:5070 ${protocol}`;
  /** Hostname targets: the event that already declares `HTTPS` at the last position. */
  const hostnameTargets = Array.from({ length: 12 }, () => OPEN('proxy.example.com:5070', 'HTTPS'));
  /** Internet targets: a second cluster, because the first token masks as `<IP>`. */
  const internetTargets = (protocol: string): string => OPEN('183.62.156.108:22', protocol);

  it('separates a minority of two when another event keeps the majority spelling', () => {
    // Proxifier, measured: 946 lines of `… HTTPS` in one cluster and 8 of them in a second
    // cluster with 2 `SOCKS5` lines, which wildcarded the protocol for all ten. The floor
    // of three refuses the pair, and refusing it costs the whole 954-line event its
    // grouping (GA 51.2 against 99.0). The floor is waived because `HTTPS` is not a value
    // here — another event's template keeps it as text.
    const lines = [
      ...hostnameTargets,
      ...Array.from({ length: 8 }, () => internetTargets('HTTPS')),
      internetTargets('SOCKS5'),
      internetTargets('SOCKS5'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(internetTargets('HTTPS'))?.abstractTemplate).toContain(' HTTPS');
    expect(run.match(internetTargets('SOCKS5'))?.abstractTemplate).toContain(' SOCKS5');
  });

  it('keeps the floor when no event declares the majority spelling', () => {
    // The same shape without the sibling: `shard b` twice is a value with two spellings,
    // and the floor is what stops a value distribution being read as a vocabulary.
    const lines = [
      ...Array.from({ length: 8 }, () => internetTargets('HTTPS')),
      internetTargets('SOCKS5'),
      internetTargets('SOCKS5'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('separates an outlier whose text contains the majority spelling', () => {
    // Linux, measured: 122 lines write `by (uid=0)` and one writes `by LOGIN(uid=0)`. The
    // annotation carries the second as its own template, and the outlier's text *contains*
    // the majority's — a sub-typed event, not a different value.
    const session = (user: string, tail: string): string =>
      `session opened for user ${user} by ${tail}`;
    const lines = [
      ...['cyrus', 'news', 'test'].flatMap((user) =>
        Array.from({ length: 4 }, () => session(user, '(uid=0)')),
      ),
      session('root', 'LOGIN(uid=0)'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(session('root', 'LOGIN(uid=0)'))?.abstractTemplate).toContain(
      'LOGIN(uid=<*>)',
    );
    // The invariant the self-consistency gate reads: the template admits its own member.
    expect(run.match(session('news', '(uid=0)'))).not.toBeNull();
  });

  it('keeps an outlier whose text does not contain the majority spelling', () => {
    // HPC, measured: the component name is a value, and one line spells it as a long
    // `SCSI-WWID:…` instead of `alt0`. Separating there writes a device name into eleven
    // other lines' template (PA 94.5 → 93.8).
    const component = (name: string, hwid: number): string =>
      `Component State Change: Component "${name}" is in the unavailable state (HWID=${hwid})`;
    const lines = [
      ...Array.from({ length: 11 }, (_unused, index) => component('alt0', 3000 + index)),
      component('SCSI-WWID:01000010:6005-08b4', 4096),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    // The quoted name keeps its pair (`"<*>"`) because the cluster's own members disagree
    // only inside the quotes — the frame stage's reading, not the separator's.
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('Component "<*>" is in');
  });
});

describe('LogParserPipeline — a literal minority under a value field', () => {
  /**
   * Linux, measured: `authentication failure` writes `user=root` on 351 lines and the
   * masker turns it into `user=<USER>`, while the probe accounts `user=guest` (17) and
   * `user=test` (4) are left literal on purpose. One cluster holds all three, and the
   * value majority wildcarded the two literals away. The annotation keeps each literal.
   */
  const failure = (user: string): string =>
    `authentication failure; logname= uid=0 euid=0 tty=NODEVssh ruser= rhost=211.46.224.253  user=${user}`;

  it('keeps a keyed literal the masker declined while the majority spells a value', () => {
    const lines = [
      ...Array.from({ length: 12 }, () => failure('root')),
      ...Array.from({ length: 6 }, () => failure('guest')),
      ...Array.from({ length: 3 }, () => failure('test')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(failure('guest'))?.abstractTemplate).toContain('user=guest');
    expect(run.match(failure('test'))?.abstractTemplate).toContain('user=test');
    expect(run.match(failure('root'))?.abstractTemplate).toContain('user=<*>');
  });

  it('leaves a value-shaped majority without a key alone', () => {
    // A placeholder with no keyed field to attach it to has no literal contract to
    // witness: the position is a value, and `bar` is one of its spellings.
    // Two closed positions, neither a word vocabulary, so only a witnessed field
    // could separate them — and `node-<NUM>` has no key to witness next to `bar`.
    const a = 'probe alpha node-123 dfl) beta gamma delta epsilon zeta eta theta iota lambda mu nu';
    const b = 'probe alpha bar level) beta gamma delta epsilon zeta eta theta iota lambda mu nu';
    const lines = [...Array.from({ length: 12 }, () => a), ...Array.from({ length: 4 }, () => b)];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(b)?.abstractTemplate).toBe(
      'probe alpha <*> <*> beta gamma delta epsilon zeta eta theta iota lambda mu nu',
    );
  });

  it('does not read a composite keyed value as a bare placeholder', () => {
    // `uid=<NUM>/<NUM>` is a keyed token whose value is two placeholders, not one value
    // skin: the witnessed-value contract is only about a whole `<NAME>` value.
    const line = (value: string): string => `probe alpha beta gamma uid=${value} delta done`;
    const lines = [
      ...Array.from({ length: 12 }, () => line('12/34')),
      ...Array.from({ length: 4 }, () => line('guest')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('guest'))?.abstractTemplate).toContain('uid=guest');
  });

  it('does not treat a placeholder-bearing minority as literal text', () => {
    // The minority is itself a value (`user=<NUM>/<NUM>`): it is not a spelling the
    // masker declined, so it cannot witness the majority as a value field either.
    const line = (value: string): string => `probe alpha beta gamma user=${value} delta done`;
    const lines = [
      ...Array.from({ length: 12 }, () => line('root')),
      ...Array.from({ length: 4 }, () => line('12/34')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('root'))?.abstractTemplate).toContain('user=');
    expect(run.match(line('12/34'))?.abstractTemplate).toContain('user=<*>/<*>');
  });

  it('refuses a lone literal spelling behind a value majority', () => {
    // One sighting is an outlier, not a second event: a mistyped value must stay a value.
    const lines = [...Array.from({ length: 12 }, () => failure('root')), failure('guest')];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(failure('guest'))?.abstractTemplate).toContain('user=<*>');
  });
});

describe('LogParserPipeline — a literal field with a value sibling', () => {
  /**
   * Linux, measured: 117 `authentication failure` lines agree on `tty=NODEVssh`, and the
   * one line that reports the same failure with an empty `rhost` carries `tty=:0` as well.
   * The outlier is a *value skin* — masking already read `0` as a number — while the
   * majority spelling is text, and the annotation keeps it (`tty=NODEVssh`). Refusing the
   * pair costs all 117 lines their literal, which is 5.9pp of that corpus's PA.
   */
  const auth = (tty: string, rhost: string): string =>
    `authentication failure; logname= uid=0 euid=0 tty=${tty} ruser= rhost=${rhost}`;

  it('keeps the literal the majority spells when the minority is a value', () => {
    const lines = [
      ...Array.from({ length: 12 }, () => auth('NODEVssh', '218.188.2.4')),
      auth(':0', ''),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(auth('NODEVssh', '218.188.2.4'))?.abstractTemplate).toContain('tty=NODEVssh');
    // The outlier renders its own spelling, which is what its annotation writes.
    expect(run.match(auth(':0', ''))?.abstractTemplate).toContain('tty=:');
  });

  it('renders an empty field the way its line spells it', () => {
    // The same Linux family, read to the end. The outlier has two things wrong with the
    // template it was given: the `tty` it does not share, and an `rhost` that is *empty*.
    // `rhost=<*>` says a value goes there, and nothing went there — so the line writes
    // `rhost=`, which is what its annotation writes. A field with nothing in it is a
    // rendering, not a second event: both spellings stay in one cluster, and each line
    // answers for its own.
    const lines = [
      ...Array.from({ length: 12 }, () => auth('NODEVssh', '218.188.2.4')),
      auth(':0', ''),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    const outlier = run.match(auth(':0', ''))?.abstractTemplate ?? '';
    expect(outlier).toContain('tty=:<*>');
    expect(outlier.endsWith('rhost=')).toBe(true);
    // The filled lines are untouched: they carry a value at that position, and `<*>` is
    // how the annotation writes it.
    const filled = run.match(auth('NODEVssh', '218.188.2.4'))?.abstractTemplate ?? '';
    expect(filled).toContain('tty=NODEVssh');
    expect(filled.endsWith('rhost=<*>')).toBe(true);
  });

  it('refuses two positions that each witness a literal', () => {
    // Two text positions in one cluster is two events sharing a cluster, and nothing in
    // the tokens says which one the statement is about. The doctrine is unchanged: an
    // ambiguous cluster is not separated.
    const steady = 'alpha NODEVssh sda1 probe one two three four';
    const lines = [
      ...Array.from({ length: 12 }, () => steady),
      'alpha :0 :7 probe one two three four',
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(steady)?.abstractTemplate).toBe('alpha <*> <*> probe one two three four');
  });

  it('refuses a bare-word minority, which is a vocabulary and not a value skin', () => {
    const lines = [
      ...Array.from({ length: 12 }, () => 'shard tty=NODEVssh replied ok'),
      ...Array.from({ length: 2 }, () => 'shard tty=ssh replied ok'),
      ...Array.from({ length: 2 }, () => 'shard tty=:7 replied ok'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(lines[0]!)?.abstractTemplate).toBe('shard <*> replied ok');
  });

  it('keeps a keyed skeleton word that carries numeric placeholders', () => {
    // Mac's CCFile capture notices: the reason kind names the event while the counters
    // beside it are values. The annotation keeps every kind word.
    const reason = (kind: string): string =>
      `CCFile::captureLog Received Capture notice id: 1498928900.759059, reason = ${kind}:sts:5_rsn:0`;
    const lines = [
      ...Array.from({ length: 5 }, () => reason('AuthFail')),
      ...Array.from({ length: 2 }, () => reason('AssocFail')),
      ...Array.from({ length: 2 }, () => reason('DeauthInd')),
      reason('RoamFail'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('AuthFail:sts:<*>_rsn:<*>');
    expect(run.match(lines[9]!)?.abstractTemplate).toContain('RoamFail:sts:<*>_rsn:<*>');
  });

  it('can be switched off, which is how its gain is priced', () => {
    const run = new LogParserPipeline({
      drain: { simTh: 0.7, depth: 4, maxChildren: 100 },
      layers: { dataPlane: { eventSeparation: { enabled: true, witnessLiteral: false } } },
    });
    run.parseBatch([
      ...Array.from({ length: 12 }, () => auth('NODEVssh', '218.188.2.4')),
      auth(':0', ''),
    ]);

    expect(run.stats.eventsSeparated).toBe(0);
    // Without the witness the position is a bare wildcard: the key frame cannot help,
    // because the minority's frame is `:` and the majority carries no marker at all.
    expect(run.match(auth('NODEVssh', '218.188.2.4'))?.abstractTemplate).toContain(
      'euid=<*> <*> ruser=',
    );
  });

  it('refuses a minority that rivals the literal', () => {
    // Three value sightings against six lines is a distribution at the position, and a
    // distribution is what the annotation masks.
    const lines = [
      ...Array.from({ length: 6 }, () => 'probe tty=NODEVssh ok'),
      ...Array.from({ length: 3 }, () => 'probe tty=:1 ok'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });
});

describe('LogParserPipeline — a vocabulary of names is text, not a value', () => {
  /**
   * Hadoop, measured: 25 lines in one cluster carry two closed vocabularies at once —
   * `Task|TaskAttempt` at one position and `SCHEDULED|UNASSIGNED` at another — and the
   * annotation keeps both words (`Task Transitioned from NEW to SCHEDULED`). Every gate
   * in the separator except this one refuses a second closed position, because two
   * positions with several spellings each cannot say which one the event is about.
   *
   * A *word* is the answer. `Task` and `SCHEDULED` are names the event spells out; a
   * number or a value skin is a value. So the ambiguity is only real when at least one
   * candidate is a value, and two or more word vocabularies are two pieces of text.
   */
  const transition = (kind: string, from: string, to: string): string =>
    `2015-10-18 18:01:01,007 INFO ${kind} Transitioned from ${from} to ${to}`;

  it('keeps every word position when two closed vocabularies meet', () => {
    const lines = [
      ...Array.from({ length: 12 }, () => transition('Task', 'NEW', 'SCHEDULED')),
      ...Array.from({ length: 13 }, () => transition('TaskAttempt', 'NEW', 'UNASSIGNED')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(transition('Task', 'NEW', 'SCHEDULED'))?.abstractTemplate).toContain(
      'Task Transitioned from NEW to SCHEDULED',
    );
    expect(run.match(transition('TaskAttempt', 'NEW', 'UNASSIGNED'))?.abstractTemplate).toContain(
      'TaskAttempt Transitioned from NEW to UNASSIGNED',
    );
  });

  it('keeps a third word position as well', () => {
    const line = (kind: string, from: string, to: string, node: string): string =>
      `2015-10-18 18:01:01,007 INFO ${kind} Transitioned from ${from} to ${to} on ${node}`;
    const lines = [
      ...Array.from({ length: 6 }, () => line('Task', 'NEW', 'SCHEDULED', 'normal')),
      ...Array.from({ length: 6 }, () => line('TaskAttempt', 'NEW', 'UNASSIGNED', 'normal')),
      ...Array.from({ length: 6 }, () => line('Container', 'RUNNING', 'DONE', 'disk')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('Container', 'RUNNING', 'DONE', 'disk'))?.abstractTemplate).toContain(
      'Container Transitioned from RUNNING to DONE on disk',
    );
  });

  it('refuses the pair when either position holds values rather than names', () => {
    // `0` and `5` are values under every reading, and a cluster that varies at both is
    // the ambiguity the separator has always refused.
    const lines = [
      ...Array.from({ length: 12 }, () => 'task 0 step 5 queued'),
      ...Array.from({ length: 4 }, () => 'task 1 step 5 queued'),
      ...Array.from({ length: 4 }, () => 'task 0 step 6 queued'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(lines[0]!)?.abstractTemplate).toBe('task <*> step <*> queued');
  });

  it('refuses positions that vary independently of one another', () => {
    // Three names that move on their own are three variables, not one: every combination
    // would become its own template while the annotation keeps one, which is a grouping
    // loss (measured at −2.5pp of GA before this gate existed).
    const line = (kind: string, from: string, to: string): string =>
      `Transitioned ${kind} ${from} to ${to} channel alpha beta gamma delta`;
    const lines = [
      ...Array.from({ length: 5 }, () => line('Task', 'NEW', 'RUNNING')),
      ...Array.from({ length: 5 }, () => line('Task', 'NEW', 'DONE')),
      ...Array.from({ length: 5 }, () => line('Task', 'OLD', 'RUNNING')),
      ...Array.from({ length: 5 }, () => line('Attempt', 'NEW', 'RUNNING')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
  });

  it('refuses a claim that would render half of a phrase', () => {
    // BGL: `No child processes` against `Bad file descriptor`. The first word carries
    // more spellings than a vocabulary may hold, so only the last two are candidates —
    // and rendering them keeps `processes` while losing `No`, a template no reading of
    // the event produces. The claim has to cover the whole varying part of the shape.
    const line = (tag: string, kind: string, detail: string): string =>
      `ciod: ${tag} error ${kind} ${detail} on node alpha beta gamma`;
    const lines = [
      ...Array.from({ length: 4 }, () => line('first', 'alpha', 'one')),
      ...Array.from({ length: 4 }, () => line('second', 'beta', 'two')),
      ...Array.from({ length: 4 }, (_, index) => line(`extra${index}`, 'alpha', 'one')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('error <*> <*> on node');
  });

  it('keeps a keyed word field whose spellings repeat, and refuses its values', () => {
    // Mac's `IOPMPowerSource ... onSleep ... 'ExternalConnected': Yes` and Android's
    // `ledNotification == null?true` keep the word the annotation keeps: a keyed plain
    // word that repeats is a field the event spells out, not a misspelt value. A keyed
    // position holding numbers or placeholder skins stays a value and is not separated.
    const line = (kind: string, phase: string): string =>
      `event EventType: ${kind} Phase: ${phase} channel alpha beta gamma delta`;
    const lines = [
      ...Array.from({ length: 12 }, () => line('Task', 'Start')),
      ...Array.from({ length: 12 }, () => line('Attempt', 'Stop')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('Task', 'Start'))?.abstractTemplate).toBe(
      'event EventType: Task Phase: Start channel alpha beta gamma delta',
    );
    expect(run.match(line('Attempt', 'Stop'))?.abstractTemplate).toBe(
      'event EventType: Attempt Phase: Stop channel alpha beta gamma delta',
    );
  });

  it('separates a keyed word field when one spelling is a single outlier', () => {
    // Hadoop writes `EventType: TASK_ABORT` twice and `EventType: JOB_SETUP` once in
    // the same cluster; the annotation keeps both spellings literal. A keyed word
    // position whose two spellings form a 2/1 pair is a named event, not a value
    // distribution — the minority is the only alternative spelling.
    const line = (kind: string): string =>
      `Processing the event EventType: ${kind} channel alpha beta gamma delta`;
    const lines = [...Array.from({ length: 2 }, () => line('TASK_ABORT')), line('JOB_SETUP')];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('TASK_ABORT'))?.abstractTemplate).toContain('EventType: TASK_ABORT');
    expect(run.match(line('JOB_SETUP'))?.abstractTemplate).toContain('EventType: JOB_SETUP');
  });

  it('separates an inline keyed word field like MotionEvent action=', () => {
    const line = (action: string): string =>
      `onInterceptTouchEvent MotionEvent { action=${action}, actionButton=0, id[0]=0, x[0]=317.0, y[0]=419.0, toolType[0]=TOOL_TYPE_FINGER, buttonState=0, metaState=0, pointerCount=1 }`;
    const run = pipeline();
    run.parseBatch([
      ...Array.from({ length: 2 }, () => line('ACTION_DOWN')),
      ...Array.from({ length: 2 }, () => line('ACTION_UP')),
    ]);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('ACTION_DOWN'))?.abstractTemplate).toContain('action=ACTION_DOWN,');
    expect(run.match(line('ACTION_UP'))?.abstractTemplate).toContain('action=ACTION_UP,');
  });

  it('separates a one/one word pair but not a keyed one', () => {
    const line = (phase: string): string => `populate key phase ${phase} done`;
    const run = pipeline();
    run.parseBatch([line('Begin'), line('End')]);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(line('Begin'))?.abstractTemplate).toContain('phase Begin');
    expect(run.match(line('End'))?.abstractTemplate).toContain('phase End');

    const keyed = pipeline();
    keyed.parseBatch(['EventType: Begin done', 'EventType: End done']);
    expect(keyed.stats.eventsSeparated).toBe(0);
  });

  it('keeps a driver name after the word driver as literal text', () => {
    const line = (name: string): string => `usbcore: registered new driver ${name}`;
    const names = ['usbfs', 'hub', 'hiddev', 'usbhid'];
    const run = pipeline();
    run.parseBatch(names.map(line));

    expect(run.stats.eventsSeparated).toBe(1);
    for (const name of names) {
      expect(run.match(line(name))?.abstractTemplate).toContain(`driver ${name}`);
    }
  });

  it('still refuses a keyed word value that is not a 2/1 pair', () => {
    const line = (kind: string): string =>
      `event EventType: ${kind} channel alpha beta gamma delta`;
    const run = pipeline();
    run.parseBatch([
      ...Array.from({ length: 2 }, () => line('TASK_ABORT')),
      ...Array.from({ length: 2 }, () => line('JOB_SETUP')),
    ]);
    expect(run.stats.eventsSeparated).toBe(0);

    const runThree = pipeline();
    runThree.parseBatch([
      ...Array.from({ length: 2 }, () => line('TASK_ABORT')),
      line('JOB_SETUP'),
      line('TASK_FAILED'),
    ]);
    expect(runThree.stats.eventsSeparated).toBe(0);

    const runValue = pipeline();
    runValue.parseBatch([...Array.from({ length: 2 }, () => line('<NUM>')), line('<IP>')]);
    expect(runValue.stats.eventsSeparated).toBe(0);
  });

  it('refuses a keyed field carrying a value skin', () => {
    const line = (kind: string): string =>
      `event EventType: ${kind} channel alpha beta gamma delta`;
    const lines = [
      ...Array.from({ length: 12 }, () => line('<NUM>')),
      ...Array.from({ length: 12 }, () => line('<IP>')),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(line('<NUM>'))?.abstractTemplate).toBe(
      'event EventType: <*> channel alpha beta gamma delta',
    );
  });

  it('keeps a keyed skeleton word that carries numeric placeholders', () => {
    // Mac's CCFile capture notices: the reason kind names the event while the counters
    // beside it are values. The annotation keeps every kind word.
    const reason = (kind: string): string =>
      `CCFile::captureLog Received Capture notice id: 1498928900.759059, reason = ${kind}:sts:5_rsn:0`;
    const lines = [
      ...Array.from({ length: 5 }, () => reason('AuthFail')),
      ...Array.from({ length: 2 }, () => reason('AssocFail')),
      ...Array.from({ length: 2 }, () => reason('DeauthInd')),
      reason('RoamFail'),
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(run.match(lines[0]!)?.abstractTemplate).toContain('AuthFail:sts:<*>_rsn:<*>');
    expect(run.match(lines[9]!)?.abstractTemplate).toContain('RoamFail:sts:<*>_rsn:<*>');
  });

  it('can be switched off, which is how its gain is priced', () => {
    const run = new LogParserPipeline({
      drain: { simTh: 0.7, depth: 4, maxChildren: 100 },
      layers: { dataPlane: { eventSeparation: { enabled: true, wordVocabulary: false } } },
    });
    run.parseBatch([
      ...Array.from({ length: 12 }, () => transition('Task', 'NEW', 'SCHEDULED')),
      ...Array.from({ length: 13 }, () => transition('TaskAttempt', 'NEW', 'UNASSIGNED')),
    ]);

    expect(run.stats.eventsSeparated).toBe(0);
    expect(run.match(transition('Task', 'NEW', 'SCHEDULED'))?.abstractTemplate).toContain(
      'Transitioned from NEW to <*>',
    );
  });
});

describe('LogParserPipeline — paired literal separation', () => {
  it('splits a two-member cluster whose paired spellings are words', () => {
    const lines = [
      '2017-07-01 19:46:26.133 Mac <NUM>:<NUM>:<NUM> : Finished generating hashes',
      '2017-07-01 19:46:26.133 Mac <NUM>:<NUM>:<NUM> : Started generating hashes',
    ];
    const run = pipeline();
    run.parseBatch(lines);

    expect(run.stats.eventsSeparated).toBe(1);
    expect(
      run.match('2017-07-01 19:46:26.133 Mac 1:2:3 : Finished generating hashes')?.abstractTemplate,
    ).toContain('Finished generating hashes');
    expect(
      run.match('2017-07-01 19:46:26.133 Mac 1:2:3 : Started generating hashes')?.abstractTemplate,
    ).toContain('Started generating hashes');
  });

  it('splits paired keyed scalar spellings and refuses value-shaped pairs', () => {
    const paired = pipeline();
    paired.parseBatch([
      'flingToHeight: vel=1.0, expand=true, target=2.0',
      'flingToHeight: vel=1.0, expand=false, target=2.0',
    ]);
    expect(paired.stats.eventsSeparated).toBe(1);
    expect(
      paired.match('flingToHeight: vel=1.0, expand=true, target=2.0')?.abstractTemplate,
    ).toContain('expand=true');

    const digitNames = pipeline();
    digitNames.parseBatch(['allocating divert_blk for eth0', 'allocating divert_blk for eth1']);
    expect(digitNames.stats.eventsSeparated).toBe(0);

    const qualified = pipeline();
    qualified.parseBatch([
      'Configuration Notice: ASL Module "com.apple.performance" claims selected messages',
      'Configuration Notice: ASL Module "com.apple.corecdp.osx.asl" claims selected messages',
    ]);
    expect(qualified.stats.eventsSeparated).toBe(0);

    const off = new LogParserPipeline({
      drain: { simTh: 0.7, depth: 4, maxChildren: 100 },
      layers: { dataPlane: { eventSeparation: { enabled: true, pairedLiteral: false } } },
    });
    off.parseBatch([
      'flingToHeight: vel=1.0, expand=true, target=2.0',
      'flingToHeight: vel=1.0, expand=false, target=2.0',
    ]);
    expect(off.stats.eventsSeparated).toBe(0);
  });
});
