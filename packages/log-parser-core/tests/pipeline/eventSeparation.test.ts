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
