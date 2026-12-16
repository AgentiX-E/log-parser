/**
 * The harness seam for the strong-reflection baseline (LibreLog RQ6).
 *
 * The core already proves that `BatchLLMParser` repairs through a dedicated
 * reflection provider. This file proves the *harness* actually reaches that
 * path: a distinct provider supplied through `SystemOptions` must survive
 * `buildSystems` → `engineSystem` → `LogParserPipeline`, be used for repair
 * rounds, and be priced under its own model id. Without this seam a paid
 * dispatch of `engine+llm+strong-reflection` could silently degrade to the
 * cheap model and publish a strong-model number the strong model never made.
 *
 * Providers are real in-process implementations (position-wise unison), not
 * mocks: templates are genuinely correct or wrong on their merits, so a pass
 * here is the same pass a network provider would earn.
 */
import { describe, expect, it } from 'vitest';
import type {
  IBatchLLMProvider,
  ILLMProvider,
  LlmBatchExtractionResult,
  LlmTemplateResult,
  VariableAnnotation,
} from '@agentix-e/log-parser-core';

import { buildSystems, engineSystem } from './systems.js';
import { DEFAULT_TUNING, FULL_SWITCHES } from '@agentix-e/log-parser-core';

function unison(samples: readonly string[]): string {
  const tokenized = samples.map((s) => s.trim().split(/\s+/).filter(Boolean));
  const first = tokenized[0] ?? [];
  if (first.length === 0) return '';
  return first
    .map((token, i) => (tokenized.every((t) => t[i] === token) ? token : '<*>'))
    .join(' ');
}

function usage(samples: readonly string[]): { promptTokens: number; completionTokens: number } {
  return {
    promptTokens: Math.ceil(samples.join('\n').length / 4) + 40,
    completionTokens: 12 + samples.length,
  };
}

/** A real, call-recording provider with a stable identity. */
class RecordingProvider implements ILLMProvider, IBatchLLMProvider {
  readonly supportsBatching = true as const;
  readonly calls: number[] = [];
  constructor(readonly modelId: string) {}

  async extractTemplate(samples: readonly string[]): Promise<LlmTemplateResult> {
    this.calls.push(samples.length);
    const template = unison(samples);
    const variables: VariableAnnotation[] = template
      .split(' ')
      .map((token, position) => ({ token, position }))
      .filter((e) => e.token === '<*>')
      .map((e) => ({ position: e.position, value: '<*>', category: 'GENERIC' as const }));
    return { template, variables, confidence: 0.9, usage: usage(samples) };
  }

  async extractTemplateBatches(
    groups: readonly (readonly string[])[],
  ): Promise<LlmBatchExtractionResult> {
    this.calls.push(groups.length);
    return {
      templates: groups.map((samples) => ({
        template: unison(samples),
        variables: [] as VariableAnnotation[],
        confidence: 0.9,
      })),
      usage: {
        promptTokens: groups.reduce((n, g) => n + Math.ceil(g.join('\n').length / 4) + 40, 0),
        completionTokens: 12 * groups.length,
      },
    };
  }
}

const CORPUS = {
  name: 'reflection-seam',
  category: 'synthetic',
  oracle: [] as readonly string[],
  // A ragged family: the first-pass unison template cannot cover the "extra"
  // lines, so verification fails and self-reflection must run.
  lines: ['node up', 'node up', 'node up extra', 'node up', 'node up extra'],
};

describe('engine+llm+strong-reflection harness seam', () => {
  it('refuses to build without both providers instead of degrading to the cheap model', () => {
    const primary = new RecordingProvider('primary/model');
    expect(() => buildSystems(['engine+llm+strong-reflection'], { provider: primary })).toThrow(
      /requires a primary provider and LOG_PARSER_BENCH_REFLECTION_MODEL/,
    );
    expect(() =>
      buildSystems(['engine+llm+strong-reflection'], { reflectionProvider: primary }),
    ).toThrow();
  });

  it('labels the system with both models so no price is misattributed', () => {
    const primary = new RecordingProvider('primary/model');
    const reflector = new RecordingProvider('reflector/model');
    const [system] = buildSystems(['engine+llm+strong-reflection'], {
      provider: primary,
      reflectionProvider: reflector,
    });
    expect(system?.model).toBe('primary/model+reflect:reflector/model');
  });

  it('forwards the reflection provider so repair rounds call it, not the primary', async () => {
    // Use priced identities so the ledger can return an exact USD for both.
    const primary = new RecordingProvider('deepseek/deepseek-chat');
    const reflector = new RecordingProvider('deepseek/deepseek-reasoner');
    // Single-partition tuning forces the ragged family into one group, so the
    // first-pass template is guaranteed to fail verification and reflection must
    // run. This isolates the wiring claim from DBSCAN's grouping choices: the
    // paid run uses the same engineSystem with the shipped tuning.
    const system = engineSystem(
      'engine+llm+strong-reflection',
      'test',
      'hybrid',
      { ...FULL_SWITCHES, partitioningMethod: 'single' },
      { provider: primary, reflectionProvider: reflector },
      DEFAULT_TUNING,
    );

    const result = await system.run(CORPUS);
    expect(result.templates.length).toBe(CORPUS.lines.length);

    // The primary produced the first pass; the ragged group forced at least one
    // repair round through the reflector. This is the wiring the paid run relies
    // on: without it reflector.calls would be empty.
    expect(primary.calls.length).toBeGreaterThan(0);
    expect(reflector.calls.length).toBeGreaterThan(0);

    // Two-model pricing is engaged: the run carries an exact ledger USD rather
    // than a single-model approximation keyed on one of the two models.
    expect(result.usage?.exactUsd).toBeGreaterThanOrEqual(0);
  });

  it('keeps the single-model hybrid identical (no reflection provider, no exact USD)', async () => {
    const primary = new RecordingProvider('primary/model');
    const [system] = buildSystems(['engine+llm'], { provider: primary });
    expect(system?.model).toBe('primary/model');
    const result = await system!.run(CORPUS);
    expect(result.usage?.exactUsd).toBeUndefined();
  });

  it('does not leak the reflector into the control system when both are requested', async () => {
    // Regression for the paid run 49710183509: sharing options across systems
    // made `engine+llm` call the reasoner, so the A/B control was not a control.
    const primary = new RecordingProvider('deepseek/deepseek-chat');
    const reflector = new RecordingProvider('deepseek/deepseek-reasoner');
    const [control, treatment] = buildSystems(['engine+llm', 'engine+llm+strong-reflection'], {
      provider: primary,
      reflectionProvider: reflector,
    });
    // The control must be labelled and priced as a single-model run.
    expect(control?.model).toBe('deepseek/deepseek-chat');
    expect(treatment?.model).toBe('deepseek/deepseek-chat+reflect:deepseek/deepseek-reasoner');

    await control!.run(CORPUS);
    // The reflector must be untouched by the control. This is the regression:
    // before the fix the control silently called the reasoner for repairs.
    expect(reflector.calls.length).toBe(0);
    // Only the treatment carries a two-model label; the control is single-model.
    // (That the treatment actually invokes the reflector is proved by the
    // single-partition engineSystem test above, which isolates wiring from DBSCAN.)
    expect(treatment?.model).toContain('reflect:');
  });
});
