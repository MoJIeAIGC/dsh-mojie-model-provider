/**
 * The request-image target as *both* attachment-seam generations spell it.
 *
 * DSH changed this seam in v0.2.2-rc.5: the single `maxBytes` target became a
 * hard `maxImageBytes` limit plus a soft `imageTargetBytes` preference, and the
 * newer store validates every field with `Number.isSafeInteger(...)` before it
 * encodes anything. A provider plugin is loaded against whichever harness the
 * user runs, so one build has to answer either generation.
 *
 * The cheapest honest way to do that is one object carrying all three names:
 *
 * - `maxBytes` — read by seams up to v0.2.2-rc.4 (the only field they know).
 * - `maxImageBytes` — the hard encoded-byte limit required from v0.2.2-rc.5 on.
 * - `imageTargetBytes` — the soft preferred size, required from v0.2.2-rc.5 on
 *   and never allowed above `maxImageBytes`.
 *
 * Both limits deliberately hold the *same* number. The old seam treated
 * `maxBytes` as the size the encoder works down to, so a soft target equal to
 * the hard limit reproduces pre-v0.2.2-rc.5 behaviour exactly: same resizing,
 * same quality ladder, same image tokens. A smaller soft target can be added
 * later as a configuration field without touching this contract.
 *
 * Extra properties are harmless to the old seam (it reads only what it knows),
 * so the union type costs nothing at runtime and nothing at the type level:
 * {@link MojieImageRequestTarget} is assignable to either generation's
 * `ImageRequestTarget`.
 *
 * Seams from v0.2.2-rc.5 on validate **all four** numbers with
 * `Number.isSafeInteger(value) && value > 0`, not just the byte limit. Budgets
 * arrive repaired (`coerceImageBudget`), but a source size can still reach here
 * fractional or unusable — `requestImageDimensions` returns the source size
 * untouched when no downscale is needed — so this module floors every input and
 * falls back to a square of the pixel budget when a size cannot be projected.
 * Repairing here keeps a bad reference from failing the turn with a message
 * that names neither the plugin nor the field.
 *
 * @module @mojieai/dsh-mojie-model-provider/image-target
 */

import { requestImageDimensions } from '@deepseek-ai/dsh-attachment'
import { DEFAULT_REQUEST_IMAGE_MAX_BYTES, DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET } from './config.js'

/** One request-image target that satisfies every seam generation this plugin supports. */
export interface MojieImageRequestTarget {
  /** Maximum request width in pixels. */
  readonly width: number
  /** Maximum request height in pixels. */
  readonly height: number
  /** Encoded-byte limit as seams up to v0.2.2-rc.4 read it. */
  readonly maxBytes: number
  /** Hard encoded-byte limit as seams from v0.2.2-rc.5 on require it. */
  readonly maxImageBytes: number
  /** Preferred encoded-byte size; kept equal to the hard limit (see the module note). */
  readonly imageTargetBytes: number
}

/** Whether one number can reach the seam as a budget or a dimension. */
function usableInteger(value: number): boolean {
  return Number.isSafeInteger(value) && value > 0
}

/**
 * Floor one seam-bound number to a positive integer.
 *
 * A fractional spelling (`2097152.5` from a hand-written patch, or pixels
 * written as a real number) keeps its magnitude instead of being discarded.
 * @param value - caller-supplied budget or dimension.
 * @returns the floored integer, or `undefined` when the value cannot serve.
 */
function flooredPositive(value: number): number | undefined {
  if (!Number.isFinite(value)) return undefined
  const floored = Math.floor(value)
  return usableInteger(floored) ? floored : undefined
}

/**
 * Build the request-image target for one stored image.
 *
 * Configuration budgets are already repaired by `coerceImageBudget`; this
 * function repeats the floor as the last boundary before the seam, because a
 * caller outside the resolver (a hand-made target, a screenshot route) can still
 * pass a fraction, and the newer seam rejects it outright.
 * @param width - source width in pixels.
 * @param height - source height in pixels.
 * @param maxPixels - total-pixel budget for the projected image.
 * @param maxImageBytes - encoded-byte limit, used as both the hard and the soft target.
 * @returns the target handed to the attachment seam.
 */
export function buildImageRequestTarget(
  width: number,
  height: number,
  maxPixels: number,
  maxImageBytes: number,
): MojieImageRequestTarget {
  const pixelBudget = flooredPositive(maxPixels) ?? DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET
  const byteLimit = flooredPositive(maxImageBytes) ?? DEFAULT_REQUEST_IMAGE_MAX_BYTES
  const sourceWidth = flooredPositive(width)
  const sourceHeight = flooredPositive(height)
  // An unusable source size has no aspect to preserve: cap with a square of the
  // pixel budget so the seam still derives a legal request image.
  const edge = Math.max(1, Math.floor(Math.sqrt(pixelBudget)))
  const projected = sourceWidth === undefined || sourceHeight === undefined
    ? undefined
    : requestImageDimensions(sourceWidth, sourceHeight, pixelBudget)
  const widthOut = projected !== undefined && usableInteger(projected.width) ? projected.width : edge
  const heightOut = projected !== undefined && usableInteger(projected.height) ? projected.height : edge
  return {
    width: widthOut,
    height: heightOut,
    maxBytes: byteLimit,
    maxImageBytes: byteLimit,
    imageTargetBytes: byteLimit,
  }
}
