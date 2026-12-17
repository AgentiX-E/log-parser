/**
 * Persist the pipeline and resume in another process.
 *
 * Run it:
 *
 *   node examples/persistence.mjs
 *
 * A pipeline learns templates as it reads. Saving that state and restoring it later
 * keeps ids and decisions stable across restarts: the same line parsed after a
 * restore gets the same template id it would have got without the interruption.
 *
 * Two forms are shown: the host-provided `IPersistenceProvider` (`persist()` /
 * `restore()` / `LogParserPipeline.restored()`) and the caller-managed string
 * snapshot (`serializeState()` / `deserialize()`). CI executes this file on every push.
 */
import assert from 'node:assert/strict';
import { LogParserPipeline } from '@agentix-e/log-parser-core';

const LINES = [
  'ERROR disk full on /dev/sda1',
  'ERROR disk full on /dev/sdb2',
  'WARN retry 3 for job 17',
];

// ── 1. Provider-managed persistence: any sync or async byte store ─────────────────────
// The contract is two methods: saveState(bytes) and loadState() -> bytes | null.
// `@agentix-e/log-parser-node` ships FilePersistence and `@agentix-e/log-parser-browser`
// ships IndexedDBPersistence; this inline store shows the shape without extra packages.
const store = new Map();
const provider = {
  saveState(bytes) {
    store.set('pipeline', Uint8Array.from(bytes));
  },
  loadState() {
    return store.get('pipeline') ?? null;
  },
};

const first = new LogParserPipeline({ persistence: provider });
await first.restore(); // no-op when the store is empty
for (const line of LINES) first.parse(line);
await first.persist();

// A new pipeline (in a fresh process, in real deployments) sees the learned templates.
const second = await LogParserPipeline.restored({ persistence: provider });
const resumed = second.parse('ERROR disk full on /dev/nvme0n1');
assert.match(resumed.template, /^ERROR disk full on </);

// And it agrees with an uninterrupted run on the same line.
const uninterrupted = new LogParserPipeline();
for (const line of LINES) uninterrupted.parse(line);
const direct = uninterrupted.parse('ERROR disk full on /dev/nvme0n1');
assert.equal(resumed.template, direct.template);
assert.equal(resumed.templateId, direct.templateId);

// ── 2. Caller-managed snapshot: one JSON string ───────────────────────────────────────
const original = new LogParserPipeline();
for (const line of LINES) original.parse(line);
const snapshot = original.serializeState(); // string, version 2.1.0

const hydrated = LogParserPipeline.deserialize(snapshot);
const afterRestore = hydrated.parse('WARN retry 4 for job 18');
assert.match(afterRestore.template, /^WARN retry <NUM> for job <NUM>$/);

// Restoring into a live pipeline replaces its learned templates.
const live = new LogParserPipeline();
live.parse('completely different line');
live.importState(snapshot);
assert.equal(live.parse('ERROR disk full on /dev/sdc3').template, direct.template);

console.log('persistence example: provider and string snapshots agree after restore');
