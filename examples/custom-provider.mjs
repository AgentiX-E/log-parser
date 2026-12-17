/**
 * Custom providers: the pipe takes any implementation of the contract.
 *
 * Run it:
 *
 *   node examples/custom-provider.mjs
 *
 * The engine never talks to a vendor. It calls two small interfaces —
 * `ILLMProvider` for template extraction and `IEmbeddingProvider` for semantic
 * partitioning — so a team can point both at a local runtime, a gateway, or an
 * in-process algorithm. This example implements both in plain JavaScript with
 * zero dependencies, zero network and zero API keys, which is also the cheapest
 * way to test a pipeline end to end.
 *
 * CI executes this file on every push, so the contract it implements is the
 * published one.
 */
import assert from 'node:assert/strict';
import { LogParserPipeline } from '@agentix-e/log-parser-core';

/**
 * A deterministic `ILLMProvider`.
 *
 * The contract is one method: given representative lines of a miss group,
 * return a template. Position-wise unison — a token is static when every sample
 * agrees on it — is the same rule a model is asked to follow, and it makes the
 * example runnable without an API key. Pricing and latency are reported through
 * `usage`, so the pipeline's cost ledger sees the spend even for a local model.
 */
class RuleTemplateProvider {
  modelId = 'example/rules-zeta';
  calls = [];

  async extractTemplate(samples) {
    this.calls.push(samples);
    const rows = samples.map((sample) => sample.trim().split(/\s+/).filter(Boolean));
    const first = rows[0] ?? [];
    const template = first
      .map((token, index) => (rows.every((row) => row[index] === token) ? token : '<*>'))
      .join(' ');
    const variables = template
      .split(' ')
      .map((token, position) => ({ token, position }))
      .filter((entry) => entry.token === '<*>')
      .map((entry) => ({ position: entry.position, value: '<*>', category: 'GENERIC' }));

    return {
      template,
      variables,
      confidence: 0.9,
      usage: {
        promptTokens: Math.ceil(samples.join('\n').length / 4) + 16,
        completionTokens: 8 + variables.length,
      },
    };
  }
}

/**
 * A deterministic `IEmbeddingProvider`: a fixed-size hashing bag of tokens,
 * L2-normalised so that cosine similarity is a dot product. Any real embedding
 * backend (local ONNX, a cloud API, a custom model) fills the same three fields
 * — `modelId`, `dimension`, `embed(texts)`.
 */
class HashEmbeddingProvider {
  modelId = 'example/hash-embedding-v1';
  dimension = 8;
  calls = 0;

  async embed(texts) {
    this.calls += 1;
    const vectors = texts.map((text) => {
      const vector = new Float32Array(this.dimension);
      for (const token of text.toLowerCase().split(/\W+/).filter(Boolean)) {
        let hash = 0;
        for (const char of token) hash = (hash * 31 + char.codePointAt(0)) >>> 0;
        vector[hash % this.dimension] += 1;
      }
      let norm = 0;
      for (const value of vector) norm += value * value;
      norm = Math.sqrt(norm);
      if (norm > 0) {
        for (let i = 0; i < vector.length; i += 1) vector[i] /= norm;
      }
      return vector;
    });
    return { vectors };
  }
}

// Two miss groups, each with its own numeric variable.
const LOGS = [
  'alpha node 1 ready',
  'alpha node 2 ready',
  'alpha node 3 ready',
  'beta node 1 waiting',
  'beta node 2 waiting',
];

const provider = new RuleTemplateProvider();
const embedding = new HashEmbeddingProvider();
const pipeline = new LogParserPipeline({ llmProvider: provider, embeddingProvider: embedding });

assert.equal(pipeline.llm, provider, 'the injected provider is what the pipeline holds');
assert.equal(pipeline.embedding, embedding, 'and so is the embedding provider');

pipeline.parseBatch(LOGS);
await pipeline.flush();
await pipeline.flush();

assert.ok(provider.calls.length > 0, 'the control plane asked the provider about the misses');
assert.ok(pipeline.stats.llmCalls > 0, 'the call is counted');
assert.ok(pipeline.stats.llmTokensConsumed > 0, 'and its usage is booked in the ledger');
assert.ok(pipeline.stats.tokensPerThousandLines > 0);
assert.equal(pipeline.stats.costPerThousandLinesUsd, null, 'unpriced model: null, not a fake $0');

// A line of a shape the model already resolved costs no further call.
const callsBefore = provider.calls.length;
const known = pipeline.parse('alpha node 9 ready');
await pipeline.flush();
assert.ok(known.template.includes('<*>') || known.abstractTemplate.includes('<*>'));
assert.equal(provider.calls.length, callsBefore, 'the learned template is now data-plane work');

// The embedding contract is usable on its own too, and its vectors are unit length.
const { vectors } = await embedding.embed(['alpha node ready', 'another line']);
assert.equal(vectors.length, 2);
assert.equal(vectors[0].length, embedding.dimension);
const norm = Math.sqrt(vectors[0].reduce((sum, value) => sum + value * value, 0));
assert.ok(Math.abs(norm - 1) < 1e-6, 'vectors are L2-normalised, as the contract promises');

console.log(
  'custom-provider ok:',
  pipeline.stats.templateCount,
  'templates,',
  pipeline.stats.llmCalls,
  'call(s)',
);
