import { describe, expect, it } from 'vitest';

import {
  renderAccuracyCostChart,
  tokenToX,
  wrapFootnote,
  type CostPoint,
} from '../../src/benchmark/costChart.js';

const PLOT = { left: 100, width: 500 } as const;

const POINTS: readonly CostPoint[] = [
  {
    name: 'log-parser (deterministic)',
    kind: 'ours',
    url: 'https://github.com/AgentiX-E/log-parser',
    fta: 0.586,
    tokensPerThousandLines: 0,
  },
  {
    name: 'LILAC',
    kind: 'open-source',
    url: 'https://github.com/LogAIBox/LILAC',
    fta: 0.81,
    tokensPerThousandLines: 12_000,
  },
  {
    name: 'Splunk',
    kind: 'closed-source',
    url: 'https://www.splunk.com/',
    fta: 0.6,
    tokensPerThousandLines: null,
  },
];

describe('tokenToX', () => {
  it('places the floor at the left edge and the ceiling at the right edge', () => {
    expect(tokenToX(1, PLOT)).toBeCloseTo(PLOT.left, 6);
    expect(tokenToX(1_000_000, PLOT)).toBeCloseTo(PLOT.left + PLOT.width, 6);
  });

  it('maps zero tokens to the floor rather than to negative infinity', () => {
    expect(tokenToX(0, PLOT)).toBeCloseTo(PLOT.left, 6);
  });

  it('is strictly increasing in tokens', () => {
    const xs = [1, 10, 100, 1_000, 10_000, 100_000, 1_000_000].map((t) => tokenToX(t, PLOT));
    for (let i = 1; i < xs.length; i += 1) {
      expect(xs[i]).toBeGreaterThan(xs[i - 1]);
    }
  });

  it('spaces each decade evenly, which is the point of a log axis', () => {
    const decadeA = tokenToX(10, PLOT) - tokenToX(1, PLOT);
    const decadeB = tokenToX(10_000, PLOT) - tokenToX(1_000, PLOT);
    expect(decadeA).toBeCloseTo(decadeB, 9);
  });

  it('clamps values beyond the ceiling so a runaway measurement cannot escape the plot', () => {
    expect(tokenToX(1e9, PLOT)).toBeCloseTo(PLOT.left + PLOT.width, 6);
  });
});

describe('renderAccuracyCostChart', () => {
  it('emits a standalone svg document', () => {
    const svg = renderAccuracyCostChart(POINTS, { title: 'Accuracy vs cost' });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg.trimEnd().endsWith('</svg>')).toBe(true);
    expect(svg).toContain('viewBox="0 0 860 520"');
    expect(svg).toContain('aria-label="Accuracy vs cost"');
  });

  it('renders one circle per disclosed point and one per undisclosed point', () => {
    const svg = renderAccuracyCostChart(POINTS);
    const circles = svg.match(/<circle /g) ?? [];
    // 3 data points + 1 legend swatch per delivery model present
    expect(circles).toHaveLength(6);
  });

  it('draws an undisclosed point as a hollow marker in the gutter', () => {
    const svg = renderAccuracyCostChart(POINTS);
    expect(svg).toContain('not disclosed');
    expect(svg).toMatch(/<circle cx="674\.0" [^>]*fill="none" stroke="#868e96"/);
  });

  it('labels every point with its name and FTA percentage', () => {
    const svg = renderAccuracyCostChart(POINTS);
    expect(svg).toContain('log-parser (deterministic) (58.6%)');
    expect(svg).toContain('LILAC (81%)');
  });

  it('omits the gutter entirely when every point discloses its cost', () => {
    const disclosedOnly = POINTS.filter((point) => point.tokensPerThousandLines !== null);
    const svg = renderAccuracyCostChart(disclosedOnly);
    expect(svg).not.toContain('not disclosed');
  });

  it('draws only the legend entries for delivery models that are present', () => {
    const oursOnly = renderAccuracyCostChart([POINTS[0]]);
    expect(oursOnly).toContain('this project');
    expect(oursOnly).not.toContain('open source, self-hosted');
    expect(oursOnly).not.toContain('closed source, cloud');
  });

  it('escapes markup in names so a hostile label cannot break the document', () => {
    const svg = renderAccuracyCostChart([{ ...POINTS[0], name: '<script>alert(1)</script>' }]);
    expect(svg).not.toContain('<script>');
    expect(svg).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
  });

  it('produces byte-identical output for the same input, regardless of point order', () => {
    const forward = renderAccuracyCostChart(POINTS, { title: 'T' });
    const reversed = renderAccuracyCostChart([...POINTS].reverse(), { title: 'T' });
    // The gutter and the plot are each sorted internally, but the legend order is
    // fixed by kind, so the two documents agree.
    expect(forward).toBe(reversed);
  });

  it('honours explicit dimensions', () => {
    const svg = renderAccuracyCostChart(POINTS, { width: 400, height: 300 });
    expect(svg).toContain('viewBox="0 0 400 300"');
    expect(svg).toContain('width="400"');
  });

  it('renders an empty chart without throwing', () => {
    const svg = renderAccuracyCostChart([]);
    expect(svg).toContain('<svg');
    expect(svg).not.toContain('<circle');
  });

  it('keeps a point at 100% FTA inside the top gridline', () => {
    const svg = renderAccuracyCostChart([{ ...POINTS[0], fta: 1 }]);
    expect(svg).toMatch(/<circle cx="[\d.]+" cy="64\.0"/);
  });

  it('omits the heading when no title is given', () => {
    const svg = renderAccuracyCostChart(POINTS);
    expect(svg).not.toContain('font-size="18"');
    expect(svg).toContain('aria-label="Accuracy versus token cost"');
  });

  it('renders the footnote under the axis, escaped', () => {
    const svg = renderAccuracyCostChart(POINTS, { note: 'Splunk & Datadog do not disclose' });
    expect(svg).toContain('>Splunk &amp; Datadog do not disclose<');
  });

  it('wraps a long footnote instead of clipping it at the right edge', () => {
    // The caption is where the chart states what it deliberately omits, so a
    // clipped caption is a failed caption. It used to be a single <text> line.
    const note = 'a '.repeat(400).trim();
    const svg = renderAccuracyCostChart(POINTS, { note });
    const lines = svg.match(/fill="#868e96">a( a)*</g) ?? [];
    expect(lines.length).toBeGreaterThan(1);
    // The invariant that matters: every line's baseline sits inside the canvas.
    const canvasHeight = Number(/viewBox="0 0 860 (\d+)"/.exec(svg)?.[1]);
    expect(canvasHeight).toBeGreaterThan(520);
    for (const baseline of svg.matchAll(
      /<text x="76" y="(\d+)" font-family="system-ui, sans-serif" font-size="10"/g,
    )) {
      expect(Number(baseline[1])).toBeLessThanOrEqual(canvasHeight);
    }
  });

  it('never emits a footnote line wider than the canvas', () => {
    const note = 'the quick brown fox jumps over the lazy dog '.repeat(8).trim();
    const svg = renderAccuracyCostChart(POINTS, { note, width: 600 });
    for (const line of wrapFootnote(note, 600 - 12)) {
      expect(line.length * 5.1).toBeLessThanOrEqual(600);
    }
    expect(svg).toContain('viewBox="0 0 600');
  });

  it('orders points sharing a token count by name, so the output is stable', () => {
    const tied = [
      { ...POINTS[0], name: 'zeta' },
      { ...POINTS[0], name: 'alpha' },
    ];
    const svg = renderAccuracyCostChart(tied);
    expect(svg.indexOf('alpha (58.6%)')).toBeLessThan(svg.indexOf('zeta (58.6%)'));
  });

  it('stacks several undisclosed points in the gutter without dropping any', () => {
    const svg = renderAccuracyCostChart([...POINTS, { ...POINTS[2], name: 'Datadog', fta: 0.4 }]);
    expect(svg.match(/fill="none"/g)).toHaveLength(2);
    expect(svg).toContain('>Splunk<');
    expect(svg).toContain('>Datadog<');
  });
});
