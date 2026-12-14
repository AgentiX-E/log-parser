/**
 * Accuracy-versus-cost chart.
 *
 * A leaderboard table answers "who is best". It does not answer "best per unit
 * of money", which is the question a team adopting a parser actually asks. This
 * module turns a set of measured and published points into a self-contained SVG
 * so the answer is a picture regenerated from data, never a hand-drawn diagram
 * that can drift away from the numbers.
 *
 * Two rules make it honest:
 *
 * 1. A system that does not disclose its token consumption is never assigned a
 *    plausible-looking cost. It is drawn in a separate "not disclosed" gutter,
 *    so the reader can see that the x position is unknown rather than zero.
 * 2. The token axis is logarithmic. Cost differences between a deterministic
 *    parser (0 tokens) and an LLM-driven one (10^4 tokens per 1k lines) span
 *    several orders of magnitude; a linear axis would collapse every
 *    token-using system into one pixel column.
 */

/** How a system is delivered — the axis that determines whether cost is paid in tokens or in licence fees. */
export type ProductKind = 'ours' | 'open-source' | 'closed-source';

/**
 * The three published columns a leaderboard ranks on.
 *
 * `ga` asks whether the lines were grouped, `pa` whether the template string is
 * right, `fta` whether both are right at once. They do not rank systems the same
 * way — a parser can group perfectly and spell every template wrong — so a chart
 * that only plots one of them answers only one of the three questions.
 */
export type ChartMetric = 'ga' | 'pa' | 'fta';

/** One point on the chart. */
export interface CostPoint {
  /** Display name. */
  readonly name: string;
  /** Delivery model. */
  readonly kind: ProductKind;
  /** Link to the project, paper or product page. */
  readonly url: string;
  /** Template F1 in the range 0..1. The y axis unless another metric is named. */
  readonly fta: number;
  /** Grouping accuracy in the range 0..1, when the source publishes it. */
  readonly ga?: number;
  /** Parsing accuracy in the range 0..1, when the source publishes it. */
  readonly pa?: number;
  /** Tokens per 1,000 log lines; `null` when the source does not disclose it. */
  readonly tokensPerThousandLines: number | null;
  /** Optional clarifier rendered in the legend. */
  readonly note?: string;
}

/** Options for {@link renderAccuracyCostChart}. */
export interface CostChartOptions {
  /** Chart heading. */
  readonly title?: string;
  /** Which accuracy metric the y axis carries. Default `fta`. */
  readonly metric?: ChartMetric;
  /** Total width in pixels. */
  readonly width?: number;
  /** Total height in pixels. */
  readonly height?: number;
  /** Footnote rendered under the axis, e.g. what is deliberately absent and why. */
  readonly note?: string;
}

/** What each metric is called on the axis and in the accessible label. */
const METRIC_LABEL: Readonly<Record<ChartMetric, string>> = {
  ga: 'grouping accuracy (GA)',
  pa: 'parsing accuracy (PA)',
  fta: 'template F1 (FTA)',
};

const DEFAULT_WIDTH = 860;
const DEFAULT_HEIGHT = 520;
/** Inner padding: title and axis labels on the outside, the "not disclosed" gutter on the right. */
const MARGIN = { top: 64, right: 210, bottom: 64, left: 76 } as const;

/** Tokens/1k values at or below this render at the left edge; log scale needs a positive floor. */
const TOKEN_FLOOR = 1;
/** Upper bound of the token axis. */
const TOKEN_CEILING = 1_000_000;

const PALETTE: Readonly<Record<ProductKind, string>> = {
  ours: '#e8590c',
  'open-source': '#1c7ed6',
  'closed-source': '#868e96',
};

const KIND_LABEL: Readonly<Record<ProductKind, string>> = {
  ours: 'this project',
  'open-source': 'open source, self-hosted',
  'closed-source': 'closed source, cloud',
};

/** Escape text for XML content and attribute values. */
function escapeXml(value: string): string {
  return value
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

/**
 * One decimal, trailing `.0` removed, so `0.927` reads as `92.7` and `0.55` reads
 * as `55` rather than `55.0`. The rounding happens before the integer test because
 * `0.55 * 100` is `55.00000000000001`: testing the raw product called an exact
 * value inexact and printed a decimal the source never had.
 */
function percentPoints(value: number): string {
  const scaled = Math.round(value * 1000) / 10;
  return Number.isInteger(scaled) ? String(scaled) : scaled.toFixed(1);
}

/** Approximate advance width of one 10px system-ui glyph, used only to break the footnote. */
const NOTE_CHAR_WIDTH = 5.1;
/** Baseline spacing between footnote lines. */
const NOTE_LINE_HEIGHT = 13;
/** Minimum baseline gap between two "cost not disclosed" labels. */
const GUTTER_LABEL_GAP = 14;

/**
 * Break a footnote into lines that fit the chart width.
 *
 * A single unwrapped line was silently clipped at the right edge, which is the
 * worst possible failure for a caption whose entire purpose is to state what the
 * chart leaves out. Wrapping is approximate — no text metrics are available in a
 * string renderer — so the estimate deliberately errs on the narrow side.
 */
export function wrapFootnote(text: string, maxWidth: number): string[] {
  const words = text.split(/\s+/).filter((word) => word.length > 0);
  const lines: string[] = [];
  let line = '';
  for (const word of words) {
    const candidate = line.length === 0 ? word : `${line} ${word}`;
    if (line.length === 0 || candidate.length * NOTE_CHAR_WIDTH <= maxWidth) {
      line = candidate;
    } else {
      lines.push(line);
      line = word;
    }
  }
  if (line.length > 0) lines.push(line);
  return lines;
}

/**
 * Map tokens/1k onto a pixel column.
 *
 * `null` never reaches this function: undisclosed points are laid out in the
 * gutter by {@link renderAccuracyCostChart}, because giving them an x position
 * would assert a measurement that does not exist.
 */
export function tokenToX(
  tokens: number,
  plot: { readonly left: number; readonly width: number },
): number {
  const clamped = Math.min(Math.max(tokens, TOKEN_FLOOR), TOKEN_CEILING);
  const span = Math.log10(TOKEN_CEILING) - Math.log10(TOKEN_FLOOR);
  return plot.left + (Math.log10(clamped) / span) * plot.width;
}

/**
 * Render the accuracy-versus-cost chart.
 *
 * @param points - Measured and published points; order does not matter.
 * @param options - Title, metric and dimensions.
 * @returns A complete `<svg>` document as a string.
 * @throws When a point does not carry the metric the chart was asked to plot.
 *   Drawing it at zero would be a measurement the source never made.
 */
export function renderAccuracyCostChart(
  points: readonly CostPoint[],
  options: CostChartOptions = {},
): string {
  const metric = options.metric ?? 'fta';
  const width = options.width ?? DEFAULT_WIDTH;
  const valueOf = (point: CostPoint): number => {
    const value = point[metric];
    if (value === undefined) {
      throw new Error(
        `renderAccuracyCostChart: point "${point.name}" has no ${metric.toUpperCase()} value, ` +
          `and plotting it at zero would assert a measurement its source never made`,
      );
    }
    return value;
  };
  const noteLines =
    options.note === undefined ? [] : wrapFootnote(options.note, width - MARGIN.left - 12);
  // The footnote grows the canvas rather than being clipped by it, and it starts
  // below the axis title instead of on top of it.
  const baseHeight = options.height ?? DEFAULT_HEIGHT;
  const axisTitleY = baseHeight - 12;
  const noteTop = axisTitleY + 18;
  const height =
    noteLines.length === 0
      ? baseHeight
      : Math.max(baseHeight, noteTop + (noteLines.length - 1) * NOTE_LINE_HEIGHT + 6);
  // The plot area is sized from the *base* height: a wrapped footnote grows the
  // canvas below the axis, it must not stretch the plot and drag the tick labels
  // down onto the axis title.
  const plot = {
    left: MARGIN.left,
    width: width - MARGIN.left - MARGIN.right,
    height: baseHeight - MARGIN.top - MARGIN.bottom,
  };
  const yOf = (fta: number): number =>
    MARGIN.top + (1 - Math.min(Math.max(fta, 0), 1)) * plot.height;

  const parts: string[] = [];
  parts.push(
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-label="${escapeXml(options.title ?? `Accuracy versus token cost — ${metric.toUpperCase()}`)}">`,
  );
  parts.push(`<rect width="${width}" height="${height}" fill="#ffffff"/>`);
  if (options.title) {
    parts.push(
      `<text x="${MARGIN.left}" y="32" font-family="system-ui, sans-serif" font-size="18" font-weight="600" fill="#212529">${escapeXml(options.title)}</text>`,
    );
  }

  // Horizontal gridlines every 20 percentage points of FTA.
  for (let tick = 0; tick <= 100; tick += 20) {
    const y = yOf(tick / 100);
    parts.push(
      `<line x1="${plot.left}" y1="${y.toFixed(1)}" x2="${(plot.left + plot.width).toFixed(1)}" y2="${y.toFixed(1)}" stroke="#dee2e6" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${plot.left - 12}" y="${(y + 4).toFixed(1)}" text-anchor="end" font-family="system-ui, sans-serif" font-size="12" fill="#495057">${tick}%</text>`,
    );
  }

  // Vertical gridlines at every decade between the floor and the ceiling. The
  // bounds are constants, so the loop is bounded by them rather than by a guard
  // that could never fire.
  const firstDecade = Math.log10(TOKEN_FLOOR);
  const lastDecade = Math.log10(TOKEN_CEILING);
  for (let decade = firstDecade; decade <= lastDecade; decade += 1) {
    const value = 10 ** decade;
    const x = tokenToX(value, plot);
    parts.push(
      `<line x1="${x.toFixed(1)}" y1="${MARGIN.top}" x2="${x.toFixed(1)}" y2="${(MARGIN.top + plot.height).toFixed(1)}" stroke="#f1f3f5" stroke-width="1"/>`,
    );
    parts.push(
      `<text x="${x.toFixed(1)}" y="${(MARGIN.top + plot.height + 20).toFixed(1)}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="11" fill="#495057">${value.toLocaleString('en-US')}</text>`,
    );
  }

  parts.push(
    `<text x="${(plot.left + plot.width / 2).toFixed(1)}" y="${axisTitleY}" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="#343a40">tokens per 1,000 lines (log scale)</text>`,
  );
  parts.push(
    `<text transform="translate(20,${(MARGIN.top + plot.height / 2).toFixed(1)}) rotate(-90)" text-anchor="middle" font-family="system-ui, sans-serif" font-size="12" fill="#343a40">${METRIC_LABEL[metric]}</text>`,
  );

  for (const [index, line] of noteLines.entries()) {
    const y = noteTop + index * NOTE_LINE_HEIGHT;
    parts.push(
      `<text x="${MARGIN.left}" y="${y}" font-family="system-ui, sans-serif" font-size="10" fill="#868e96">${escapeXml(line)}</text>`,
    );
  }

  // Undisclosed gutter: a band on the right where x carries no meaning.
  const gutterX = plot.left + plot.width + 24;
  const undisclosed = points.filter((point) => point.tokensPerThousandLines === null);
  if (undisclosed.length > 0) {
    parts.push(
      `<line x1="${(gutterX - 12).toFixed(1)}" y1="${MARGIN.top}" x2="${(gutterX - 12).toFixed(1)}" y2="${(MARGIN.top + plot.height).toFixed(1)}" stroke="#adb5bd" stroke-width="1" stroke-dasharray="4 4"/>`,
    );
    parts.push(
      `<text x="${(gutterX - 8).toFixed(1)}" y="${(MARGIN.top - 12).toFixed(1)}" font-family="system-ui, sans-serif" font-size="10" fill="#868e96">cost</text>`,
    );
    parts.push(
      `<text x="${(gutterX - 8).toFixed(1)}" y="${(MARGIN.top - 1).toFixed(1)}" font-family="system-ui, sans-serif" font-size="10" fill="#868e96">not disclosed</text>`,
    );
    // The gutter has no x to spread points along, so two references a few
    // percentage points apart would draw their labels on top of each other and
    // one system would be unreadable. Markers stay at their true y; only the
    // labels are pushed apart, by the minimum baseline gap, in y order.
    const gutterPoints = [...undisclosed]
      .map((point) => ({ point, y: yOf(valueOf(point)) }))
      .sort((a, b) => a.y - b.y || a.point.name.localeCompare(b.point.name));
    let labelFloor = -Infinity;
    for (const { point, y } of gutterPoints) {
      const labelY = Math.max(y, labelFloor + GUTTER_LABEL_GAP);
      labelFloor = labelY;
      parts.push(
        `<circle cx="${gutterX.toFixed(1)}" cy="${y.toFixed(1)}" r="5" fill="none" stroke="${PALETTE[point.kind]}" stroke-width="2"/>`,
      );
      parts.push(
        `<text x="${(gutterX + 10).toFixed(1)}" y="${(labelY + 4).toFixed(1)}" font-family="system-ui, sans-serif" font-size="11" fill="#343a40">${escapeXml(point.name)} (${percentPoints(valueOf(point))}%)</text>`,
      );
    }
  }

  // Plotted points, sorted so the drawing order is deterministic.
  const disclosed = [...points]
    .filter((point) => point.tokensPerThousandLines !== null)
    .sort((a, b) => {
      const tokens = (a.tokensPerThousandLines as number) - (b.tokensPerThousandLines as number);
      return tokens !== 0 ? tokens : a.name.localeCompare(b.name);
    });
  for (const point of disclosed) {
    const x = tokenToX(point.tokensPerThousandLines as number, plot);
    const value = valueOf(point);
    const y = yOf(value);
    parts.push(
      `<circle cx="${x.toFixed(1)}" cy="${y.toFixed(1)}" r="6" fill="${PALETTE[point.kind]}" fill-opacity="0.85"/>`,
    );
    parts.push(
      `<text x="${(x + 10).toFixed(1)}" y="${(y - 8).toFixed(1)}" font-family="system-ui, sans-serif" font-size="11" fill="#212529">${escapeXml(point.name)} (${percentPoints(value)}%)</text>`,
    );
  }

  // Legend: one swatch per delivery model actually present.
  const presentKinds = (['ours', 'open-source', 'closed-source'] as const).filter((kind) =>
    points.some((point) => point.kind === kind),
  );
  presentKinds.forEach((kind, index) => {
    const y = 12 + index * 18;
    parts.push(`<circle cx="${width - 176}" cy="${y}" r="5" fill="${PALETTE[kind]}"/>`);
    parts.push(
      `<text x="${width - 164}" y="${y + 4}" font-family="system-ui, sans-serif" font-size="11" fill="#343a40">${escapeXml(KIND_LABEL[kind])}</text>`,
    );
  });

  parts.push('</svg>');
  return parts.join('\n');
}
