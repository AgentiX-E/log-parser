/**
 * One escaper, two compilers.
 *
 * `TemplateRegex` compiles a template into regular expressions and `RunTemplate` walks one
 * against a line's tokens; both need the same literal escaping, and the copy that lived in
 * `TemplateRegex` made `RunTemplate` import the module it is now imported *by*. Keeping the
 * function here means the two compilers depend on it instead of on each other.
 */
export function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
