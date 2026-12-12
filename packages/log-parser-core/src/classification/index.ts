/**
 * Classification: severity (RFC 5424 scale) and an extensible category taxonomy.
 */

export type {
  CategoryClassifierOptions,
  CategoryQueryOptions,
  CategoryRule,
  CategoryVerdict,
  BuiltinCategory,
  LogCategory,
} from './CategoryClassifier';
export { BUILTIN_CATEGORY_RULES, CategoryClassifier } from './CategoryClassifier';
export type { LogSeverity, SeverityOptions, SeverityResult } from './SeverityClassifier';
export { SEVERITY_NUMBER, SeverityClassifier } from './SeverityClassifier';
