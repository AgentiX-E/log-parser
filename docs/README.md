# log-parser documentation

Everything you need to go from "I have log lines" to "I have templates, classes and
windowed counts, with a measured accuracy and a known cost".

## Reading paths

| You want to                                                                       | Start here                                                            | Then                                |
| --------------------------------------------------------------------------------- | --------------------------------------------------------------------- | ----------------------------------- |
| Parse logs in ten minutes                                                         | [Quickstart](./quickstart.md)                                         | [Configuration](./configuration.md) |
| Understand what a template is and why grouping and parsing are different problems | [Concepts](./concepts.md)                                             | [Architecture](./architecture.md)   |
| Add an LLM without losing control of spend                                        | [LLM integration](./llm-integration.md)                               | [Configuration](./configuration.md) |
| Write your own LLM or embedding provider                                          | [LLM integration § Writing a provider](./llm-integration.md#writing-a-provider) | [`examples/custom-provider.mjs`](../examples/custom-provider.mjs) |
| Classify severity/category and aggregate counts per window                        | [Classification and aggregation](./classification-and-aggregation.md) | [Concepts](./concepts.md)           |
| Mine text that is not a log (records, stack frames, request lines)                | [Any repeated line](./generic-text.md)                                | [Configuration](./configuration.md) |
| Save state and resume across restarts                                             | [Persistence](./configuration.md#persistence)                       | [`examples/persistence.mjs`](../examples/persistence.mjs) |
| Embed in a service: statefulness, deterministic output, streaming adapters        | [Integration contracts](./integration-contracts.md)                 | [`examples/streaming.mjs`](../examples/streaming.mjs) |
| Serve the parser over HTTP, or script it from a shell                             | [Serving and scripting](./server-and-cli.md)                          | [Quickstart](./quickstart.md)       |
| Reproduce or challenge the accuracy numbers                                       | [Evaluation](./evaluation.md)                                         | [Concepts](./concepts.md)           |
| Look up a term                                                                    | [Glossary](./glossary.md)                                             | —                                   |

## The one-paragraph version

`@agentix-e/log-parser-core` turns log lines into **templates** — the constant part of
a message with the varying parts replaced by typed placeholders — and gives every line
a stable **event identity** you can count. It does that with a data plane (Drain prefix
trees with masking, no network, no tokens) and, optionally, a control plane (an
`ILLMProvider` you inject) that resolves the groups Drain could not place and only accepts
a widening that licenses every literal it erases. Everything is dependency-injected: no
provider means zero network and zero cost, and every collaborator can be replaced.

## Packages

| Package                         | Use it when                                                                  |
| ------------------------------- | ---------------------------------------------------------------------------- |
| `@agentix-e/log-parser-core`    | You need the engine. Works in Node, browsers, Deno and Bun.                  |
| `@agentix-e/log-parser-node`    | You want streaming from files/processes and Node persistence.                |
| `@agentix-e/log-parser-browser` | You want IndexedDB persistence and browser storage.                          |
| `@agentix-e/log-parser-llm`     | You want the OpenAI-compatible provider (DeepSeek, Zhipu, OpenAI, gateways). |
| `@agentix-e/log-parser-webllm`  | You want an LLM running locally in the browser via WebGPU.                   |
| `@agentix-e/log-parser-server`  | You want a Fastify plugin with a request-scoped parse endpoint.              |
| `@agentix-e/log-parser-cli`     | You want `log-parser parse -i file.log` from a terminal.                     |

Runtime requirement: **Node.js 22 or newer**, ESM.
