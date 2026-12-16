export { NodeStreamAdapter } from './NodeStreamAdapter.js';
export { FilePersistence, MemoryPersistence } from './Persistence.js';
// Re-export the contract so hosts need only depend on this package to implement it.
export type { IPersistenceProvider } from '@agentix-e/log-parser-core';
