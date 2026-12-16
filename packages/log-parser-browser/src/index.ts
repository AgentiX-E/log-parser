export { BrowserFileAdapter } from './BrowserFileAdapter.js';
export { IndexedDBPersistence } from './IndexedDBPersistence.js';
export { WebWorkerPipeline } from './WebWorkerPipeline.js';
// Re-export the contract so browser hosts need only depend on this package.
export type { IPersistenceProvider } from '@agentix-e/log-parser-core';
