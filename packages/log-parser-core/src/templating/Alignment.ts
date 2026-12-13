/**
 * Two-sequence alignment with affine gaps.
 *
 * Two templates that describe one event at two rendered widths differ in *one* region —
 * `bytes (<*> KB) sent` against `bytes sent` — and the whole question a collapse mechanism
 * has to answer is "which region, and is it one region or two?". Plain longest-common-
 * subsequence cannot answer it: a template with six consecutive `<*>` has as many LCS
 * alignments as there are ways to pair them, and most of them invent a second gap. Two
 * gaps cost the merged template an extra wildcard, which is the difference between the
 * annotation's string and a near miss.
 *
 * So the score is lexicographic: **maximise matched tokens, then minimise the number of
 * disagreement regions**. That is the classic affine-gap alignment (one cost to open a
 * gap, none to extend it), with a disagreement region allowed to advance both sides at
 * once — a substitution is one region, not two.
 *
 * Free-standing on purpose: `TemplateRegex` compiles one template against one line, this
 * aligns two templates against each other, and the two never share state.
 */

/** One region the two sequences disagree on. Either side may be empty. */
export interface TokenGap {
  /** Index in the left sequence where the gap starts. */
  readonly leftStart: number;
  /** Index in the left sequence where the gap ends (exclusive). */
  readonly leftEnd: number;
  /** Index in the right sequence where the gap starts. */
  readonly rightStart: number;
  /** Index in the right sequence where the gap ends (exclusive). */
  readonly rightEnd: number;
}

/** An alignment: the disagreement regions in increasing order, and the match count. */
export interface Alignment {
  readonly gaps: readonly TokenGap[];
  readonly matched: number;
}

interface Score {
  readonly matches: number;
  readonly gaps: number;
}

/** A state no path reaches. `matches: -1` is what makes it lose to any real score. */
const IMPOSSIBLE: Score = { matches: -1, gaps: Number.MAX_SAFE_INTEGER };

/** How a cell was reached. `matched` paired a token; `inner` sits inside a region. */
type State = 'matched' | 'inner';
type Move = 'diagonal' | 'up' | 'left';

interface Cell {
  readonly score: Score;
  /** State of the cell this one was reached from. */
  readonly from: State;
  readonly move: Move;
}

const DEAD: Cell = { score: IMPOSSIBLE, from: 'matched', move: 'diagonal' };

/** True when `candidate` beats `incumbent`: more matches, then fewer gaps. */
function better(candidate: Score, incumbent: Score): boolean {
  return candidate.matches !== incumbent.matches
    ? candidate.matches > incumbent.matches
    : candidate.gaps < incumbent.gaps;
}

/** The score of opening a region from `score`. */
const opened = (score: Score): Score => ({ matches: score.matches, gaps: score.gaps + 1 });

/**
 * Align two token sequences.
 *
 * @example
 * alignTokens(['a', 'b', 'c'], ['a', 'b', 'c'])          // no gaps, 3 matched
 * alignTokens(['a', '<*>', 'c'], ['a', 'x', 'y', 'c'])   // one gap: 1 left token, 2 right
 */
export function alignTokens(left: readonly string[], right: readonly string[]): Alignment {
  const rows = left.length;
  const cols = right.length;
  if (rows === 0 && cols === 0) return { gaps: [], matched: 0 };
  if (rows === 0 || cols === 0) {
    return { gaps: [{ leftStart: 0, leftEnd: rows, rightStart: 0, rightEnd: cols }], matched: 0 };
  }

  // `matched[i][j]`: prefix (i, j) whose last step paired left[i-1] with right[j-1].
  // `inner[i][j]`: prefix (i, j) ending inside a disagreement region.
  const matched: Cell[][] = Array.from({ length: rows + 1 }, () =>
    new Array<Cell>(cols + 1).fill(DEAD),
  );
  const inner: Cell[][] = Array.from({ length: rows + 1 }, () =>
    new Array<Cell>(cols + 1).fill(DEAD),
  );

  // The empty prefix is reachable and costs nothing. Without it every first match is
  // built on an unreachable cell, which silently turns its score into zero.
  matched[0]![0] = { score: { matches: 0, gaps: 0 }, from: 'matched', move: 'diagonal' };

  // A whole side against nothing is one region, opened once at the origin.
  for (let i = 1; i <= rows; i += 1) {
    inner[i]![0] = { score: { matches: 0, gaps: 1 }, from: 'matched', move: 'up' };
  }
  for (let j = 1; j <= cols; j += 1) {
    inner[0]![j] = { score: { matches: 0, gaps: 1 }, from: 'matched', move: 'left' };
  }

  for (let i = 1; i <= rows; i += 1) {
    for (let j = 1; j <= cols; j += 1) {
      if (left[i - 1] === right[j - 1]) {
        const fromInner = better(inner[i - 1]![j - 1]!.score, matched[i - 1]![j - 1]!.score);
        const carry = fromInner ? inner[i - 1]![j - 1]!.score : matched[i - 1]![j - 1]!.score;
        matched[i]![j] = {
          score: { matches: carry.matches + 1, gaps: carry.gaps },
          from: fromInner ? 'inner' : 'matched',
          move: 'diagonal',
        };
      }

      // Open a region (costs one) or extend one (costs nothing). Opening is offered
      // first so that an equal-score tie opens earlier and the region stays compact.
      let best = DEAD;
      const offer = (score: Score, from: State, move: Move): void => {
        if (best.score.matches < 0 || better(score, best.score)) {
          best = { score, from, move };
        }
      };
      offer(opened(matched[i - 1]![j - 1]!.score), 'matched', 'diagonal');
      offer(opened(matched[i - 1]![j]!.score), 'matched', 'up');
      offer(opened(matched[i]![j - 1]!.score), 'matched', 'left');
      offer(inner[i - 1]![j - 1]!.score, 'inner', 'diagonal');
      offer(inner[i - 1]![j]!.score, 'inner', 'up');
      offer(inner[i]![j - 1]!.score, 'inner', 'left');
      inner[i]![j] = best;
    }
  }

  // Walk back through the stored moves; consecutive `inner` cells are one region.
  const endCell = matched[rows]![cols]!;
  const innerCell = inner[rows]![cols]!;
  let state: State = better(innerCell.score, endCell.score) ? 'inner' : 'matched';
  const total = state === 'inner' ? innerCell.score : endCell.score;

  const gaps: TokenGap[] = [];
  let i = rows;
  let j = cols;
  let regionEnd: { left: number; right: number } | null = null;

  while (i > 0 || j > 0) {
    const cell = state === 'inner' ? inner[i]![j]! : matched[i]![j]!;
    if (state === 'inner' && regionEnd === null) regionEnd = { left: i, right: j };
    if (state === 'matched' && regionEnd !== null) {
      gaps.push({
        leftStart: i,
        leftEnd: regionEnd.left,
        rightStart: j,
        rightEnd: regionEnd.right,
      });
      regionEnd = null;
    }

    // A dead cell means the reconstruction left the optimal path. That cannot happen
    // for a reachable final state, so stopping is the honest answer: an empty region
    // list is a refusal, and every caller treats a refusal as "not one event".
    if (cell.score.matches < 0) return { gaps: [], matched: -1 };

    // Every stored move points at a cell that exists: `diagonal` is only offered at
    // `i, j >= 1`, `up` only at `i >= 1`, and the origin is the one cell the loop never
    // inspects. Re-checking that here would be a branch no input can take.
    if (cell.move === 'diagonal') {
      i -= 1;
      j -= 1;
    } else if (cell.move === 'up') {
      i -= 1;
    } else {
      j -= 1;
    }
    state = cell.from;
  }
  if (regionEnd !== null) {
    gaps.push({ leftStart: i, leftEnd: regionEnd.left, rightStart: j, rightEnd: regionEnd.right });
  }

  return { gaps: gaps.reverse(), matched: total.matches };
}
