import { describe, expect, it } from 'vitest';

import {
  SEVERITY_NUMBER,
  SeverityClassifier,
  type LogSeverity,
} from '../../src/classification/SeverityClassifier';

const classifier = new SeverityClassifier();
const guessing = new SeverityClassifier({ keywordFallback: true });

describe('SeverityClassifier — RFC 5424 PRI', () => {
  it.each([
    [0, 'emergency'],
    [1, 'alert'],
    [2, 'critical'],
    [3, 'error'],
    [4, 'warning'],
    [5, 'notice'],
    [6, 'info'],
    [7, 'debug'],
  ] as const)('maps PRI <%i> to %s', (pri, expected) => {
    const result = classifier.classify(`<${pri}>Oct 11 22:14:15 mymachine su: hello`);
    expect(result).toEqual({ severity: expected, source: 'syslog-pri', confidence: 1 });
  });

  it('uses the facility-independent remainder, as RFC 5424 requires', () => {
    // <34> = facility 4 (auth) * 8 + severity 2 (critical).
    expect(classifier.classify('<34>Oct 11 22:14:15 host su: auth failure').severity).toBe(
      'critical',
    );
    expect(classifier.classify('<165>1 2024-01-01T00:00:00Z host app - - - x').severity).toBe(
      'notice',
    );
    expect(classifier.classify('<191>raw').severity).toBe('debug');
  });

  it('wins over a textual level token in the same line', () => {
    // PRI 11 -> severity 3 -> error, even though the message says INFO.
    const result = classifier.classify('<11>2024-01-01 INFO something happened');
    expect(result.source).toBe('syslog-pri');
    expect(result.severity).toBe('error');
  });

  it('ignores an out-of-range PRI and falls through', () => {
    expect(classifier.classify('<192>2024-01-01 WARN out of range').severity).toBe('warning');
    expect(classifier.classify('<999>plain text').severity).toBe('unknown');
  });
});

describe('SeverityClassifier — textual tokens', () => {
  it('reads key=value pairs from structured and logfmt lines', () => {
    expect(classifier.classify('time=2024-01-01T00:00:00Z level=ERROR msg=boom').severity).toBe(
      'error',
    );
    expect(classifier.classify('ts=1 severity: "warn" msg=x').severity).toBe('warning');
    expect(classifier.classify('lvl=TRACE x').severity).toBe('trace');
  });

  it('reads quoted JSON level fields', () => {
    expect(classifier.classify('{"level":"error","msg":"boom"}').severity).toBe('error');
    expect(classifier.classify('{"severity":"WARN","msg":"slow"}').severity).toBe('warning');
  });

  it('reads a bracketed prefix', () => {
    expect(classifier.classify('[INFO] application started').severity).toBe('info');
    expect(classifier.classify('[WARN]: disk almost full').severity).toBe('warning');
    expect(classifier.classify('[DEBUG] x').severity).toBe('debug');
  });

  it('reads the log4j and java.util.logging layouts', () => {
    expect(
      classifier.classify('2024-01-01 12:00:00,123 ERROR [main] com.example.App - boom').severity,
    ).toBe('error');
    expect(
      classifier.classify('2024-01-01 12:00:00 INFO  [main] Application started').severity,
    ).toBe('info');
    expect(classifier.classify('SEVERE: Servlet.service() threw exception').severity).toBe(
      'critical',
    );
  });

  it('reads the python logging layout', () => {
    expect(
      classifier.classify('2024-01-01 12:00:00,123 - root - WARNING - low disk').severity,
    ).toBe('warning');
    expect(classifier.classify('2024-01-01 12:00:00,123 - root - CRITICAL - dead').severity).toBe(
      'critical',
    );
  });

  it('never guesses a level from prose', () => {
    // The uppercase-only standalone rule exists precisely so that this stays unknown.
    expect(classifier.classify('the error rate is 0.1 and warnings are rare')).toEqual({
      severity: 'unknown',
      source: 'none',
      confidence: 0,
    });
    expect(classifier.classify('error: something failed badly').severity).toBe('unknown');
  });

  it('maps the conventional aliases', () => {
    expect(classifier.classify('[FATAL] x').severity).toBe('critical');
    expect(classifier.classify('[ERR] x').severity).toBe('error');
    expect(classifier.classify('[CRIT] x').severity).toBe('critical');
    expect(classifier.classify('[PANIC] x').severity).toBe('emergency');
    expect(classifier.classify('[NOTICE] x').severity).toBe('notice');
    expect(classifier.classify('[VERBOSE] x').severity).toBe('debug');
    expect(classifier.classify('[SILLY] x').severity).toBe('trace');
  });

  it('scans past upper-case words that are not levels', () => {
    const result = classifier.classify('ABANDONED THREAD pool-1-worker-2 finished');
    expect(result.severity).toBe('unknown');
    expect(result.source).toBe('none');
  });

  it('does not invent a level from a non-level bracket such as a thread name', () => {
    const result = classifier.classify('2024-01-01 12:00:00 [main] something happened');
    expect(result.source).toBe('none');
  });
});

describe('SeverityClassifier — explicit field', () => {
  it('trusts an extracted field above everything else', () => {
    expect(classifier.classify('<0>ERROR level=error', 'debug')).toEqual({
      severity: 'debug',
      source: 'field',
      confidence: 1,
    });
  });

  it('accepts numeric fields on the RFC scale', () => {
    expect(classifier.classify('x', '3').severity).toBe('error');
    expect(classifier.classify('x', '0').severity).toBe('emergency');
  });

  it('accepts pino numeric levels without colliding with the RFC scale', () => {
    expect(classifier.classify('x', '10').severity).toBe('trace');
    expect(classifier.classify('x', '30').severity).toBe('info');
    expect(classifier.classify('x', '40').severity).toBe('warning');
    expect(classifier.classify('x', '50').severity).toBe('error');
    expect(classifier.classify('x', '60').severity).toBe('critical');
  });

  it('falls through when the field is not a severity', () => {
    expect(classifier.classify('[WARN] x', 'not-a-level').severity).toBe('warning');
    expect(classifier.classify('plain', '').source).toBe('none');
  });

  it('normalises case, whitespace and long spellings', () => {
    expect(classifier.normalize('  Warning ')).toBe('warning');
    expect(classifier.normalize('INFORMATION')).toBe('info');
    expect(classifier.normalize('')).toBeUndefined();
    expect(classifier.normalize('42')).toBeUndefined();
  });
});

describe('SeverityClassifier — opt-in keyword fallback', () => {
  it('is off by default', () => {
    expect(classifier.classify('connection refused by peer').severity).toBe('unknown');
  });

  it('guesses from failure vocabulary when enabled, at low confidence', () => {
    const refused = guessing.classify('connection refused by peer');
    expect(refused).toEqual({ severity: 'error', source: 'keyword', confidence: 0.4 });
    expect(guessing.classify('kernel: oom-killer invoked').severity).toBe('critical');
    expect(guessing.classify('segmentation fault at 0x0').severity).toBe('critical');
    expect(guessing.classify('retrying in 3s').severity).toBe('warning');
    expect(guessing.classify('the error rate is 0.1').severity).toBe('error');
  });

  it('prefers an explicit token over the guess', () => {
    expect(guessing.classify('[INFO] connection refused').severity).toBe('info');
  });
});

describe('SEVERITY_NUMBER', () => {
  it('is strictly increasing across the RFC 5424 scale', () => {
    const ordered: LogSeverity[] = [
      'debug',
      'info',
      'notice',
      'warning',
      'error',
      'critical',
      'alert',
      'emergency',
    ];
    for (let i = 1; i < ordered.length; i += 1) {
      expect(SEVERITY_NUMBER[ordered[i]!]).toBeGreaterThan(SEVERITY_NUMBER[ordered[i - 1]!]);
    }
  });

  it('keeps trace below debug and unknown at zero', () => {
    expect(SEVERITY_NUMBER.trace).toBeLessThan(SEVERITY_NUMBER.debug);
    expect(SEVERITY_NUMBER.unknown).toBe(0);
  });
});

describe('SeverityClassifier — long spellings reachable from a line', () => {
  /**
   * `normalize('INFORMATION')` has always worked, which is why the alias looked
   * covered. It was not: every token extractor capped the word at nine letters,
   * so `information` never reached `normalize` and the alias was dead in the one
   * path that matters. A level that only exists in one spelling is a level the
   * classifier cannot see.
   */
  it('reads a ten-plus-letter level from a structured field', () => {
    expect(classifier.classify('level=information hello')).toEqual({
      severity: 'info',
      source: 'token',
      confidence: 0.95,
    });
  });

  it('reads a ten-plus-letter level at a structural position', () => {
    expect(classifier.classify('2024-01-01 INFORMATION [main] started').severity).toBe('info');
    expect(classifier.classify('INFORMATION: started').severity).toBe('info');
    expect(classifier.classify('[INFORMATION] started').severity).toBe('info');
  });

  it('still refuses a long upper-case word that is not a level', () => {
    expect(classifier.classify('PROCESSING COMPLETED for batch 7').source).toBe('none');
  });
});

describe('SeverityClassifier — numeric levels mean what the ecosystem says', () => {
  /**
   * The same digits are two different scales. `20` is `debug` in pino/bunyan and
   * `info` in Python's `logging`, and a numeric level field is exactly how a
   * Python service emits `%(levelno)s`. Reading one as the other moved every
   * level by one step — silently, because both readings are plausible.
   */
  it('reads digits on the pino scale by default', () => {
    expect(classifier.classify('x', '20').severity).toBe('debug');
    expect(classifier.classify('x', '50').severity).toBe('error');
  });

  it('reads digits on the python scale when asked', () => {
    const python = new SeverityClassifier({ numericScale: 'python' });
    expect(python.classify('x', '10').severity).toBe('debug');
    expect(python.classify('x', '20').severity).toBe('info');
    expect(python.classify('x', '30').severity).toBe('warning');
    expect(python.classify('x', '40').severity).toBe('error');
    expect(python.classify('x', '50').severity).toBe('critical');
  });

  it('keeps the RFC 5424 digits identical under either scale', () => {
    const python = new SeverityClassifier({ numericScale: 'python' });
    // `0`-`7` is the syslog scale in both ecosystems, so it is never reinterpreted.
    expect(python.classify('x', '3').severity).toBe('error');
    expect(classifier.classify('x', '3').severity).toBe('error');
  });

  it('still refuses a number that belongs to neither scale', () => {
    const python = new SeverityClassifier({ numericScale: 'python' });
    expect(python.normalize('42')).toBeUndefined();
    expect(python.normalize('9')).toBeUndefined();
  });
});
