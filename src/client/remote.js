/**
 * Resolve one generated Remote namespace service across DSH versions.
 *
 * DSH 0.4 renamed the Cordis service keys from `remote.<name>` to
 * `remote:<name>` while keeping dot-to-colon normalization as a transition
 * compatibility layer. Older hosts only know the dotted key. Reading through
 * `ctx.get` lets one build address the service under either key without
 * declaring an inject key that exists on only one host generation.
 *
 * @param {object} ctx - browser plugin context.
 * @param {string} name - Remote namespace (`llm`, `credentials`, `workspaceFiles`).
 * @returns {object} the installed Remote namespace service.
 */
export function remoteService(ctx, name) {
  const key = `remote.${name}`
  const service = typeof ctx.get === 'function' ? ctx.get(key) : undefined
  if (service !== undefined) return service
  const fallback = ctx.remote?.[name]
  if (fallback !== undefined) return fallback
  throw new Error(`${key} is unavailable`)
}
