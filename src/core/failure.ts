/**
 * Build an `LlmError` carrying a provider-owned failure code.
 *
 * DSH tightened this in v0.2.2-alpha.2: `new LlmError(message, code)` now only
 * accepts the harness's own failure codes, and anything provider-specific goes
 * through `LlmError.fromFailure({ message, code, ...facts }, { cause })`. The
 * older seams (this plugin's floor is v0.2.1-rc.2) have no `fromFailure` at all
 * and accept any code string in the constructor.
 *
 * The difference is compile-time only — both releases store the same
 * `LlmFailure` — so one helper can serve both by preferring the factory when the
 * running harness has it:
 *
 * - harness >= v0.2.2-alpha.2: `LlmError.fromFailure(failure, { cause })`.
 * - harness <  v0.2.2-alpha.2: `new LlmError(message, code, options)`.
 *
 * The check happens per call, not at module load, so a plugin that outlives a
 * harness hot-swap keeps using whichever is present.
 *
 * @module @mojieai/dsh-mojie-model-provider/core/failure
 */

import { LlmError } from '@deepseek-ai/dsh-llm'

/**
 * Facts one provider failure may carry, in the shape both seam generations
 * accept. `code` is provider-owned and never validated here: a relay's own
 * taxonomy (`MEDIA_TASK_FAILED`, `HTTP_418`, …) is exactly what the caller means
 * to report.
 */
export interface MojieFailureFacts {
  /** Valid HTTP status observed at the provider boundary. */
  readonly status?: number
  /** Provider-requested retry delay in milliseconds. */
  readonly providerRetryAfterMs?: number
  /** Opaque provider request id, when the response exposed one. */
  readonly requestId?: string
  /** Additional retained images to offload, only with `IMAGE_OFFLOAD_REQUIRED`. */
  readonly offloadImages?: number
  /** Underlying error, retained as the error's cause. */
  readonly cause?: unknown
}

/** The factory the newer harness exposes; absent on older ones. */
type FailureFactory = (
  failure: Record<string, unknown>,
  options?: { readonly cause?: unknown },
) => LlmError

/** The pre-v0.2.2-alpha.2 constructor, which accepts any code string. */
type LegacyConstructor = new (
  message: string,
  code: string,
  options?: Record<string, unknown>,
) => LlmError

/**
 * Build a typed LLM failure for a provider-owned code.
 * @param message - non-empty human-readable summary.
 * @param code - provider-owned stable machine code.
 * @param facts - optional status, retry hint, request id, offload count, and cause.
 * @returns the typed failure, built the way the running harness expects.
 */
export function llmFailure(message: string, code: string, facts: MojieFailureFacts = {}): LlmError {
  const { cause, ...rest } = facts
  const factory = (LlmError as unknown as { fromFailure?: FailureFactory }).fromFailure
  if (typeof factory === 'function') {
    return factory({ message, code, ...rest }, cause === undefined ? undefined : { cause })
  }
  const Legacy = LlmError as unknown as LegacyConstructor
  return new Legacy(message, code, cause === undefined ? { ...rest } : { ...rest, cause })
}
