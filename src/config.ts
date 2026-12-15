import type { Volatile } from '@deepseek-ai/cordis'
import { isVolatile } from '@deepseek-ai/cosmokit'
import z from '@deepseek-ai/schemastery'
import { LlmError, type ModelModality, type SystemPromptUpdate } from '@deepseek-ai/dsh-llm'
import { normalizeBaseURL } from './core/endpoint.js'

/**
 * One explicitly configured Mojie model entry.
 */
export interface MojieModelConfig {
  /** Exact provider model id. */
  id: string
  /** Human-readable display name. */
  name?: string
  /** Optional selector description. */
  description?: string
  /** Maximum combined context window when known. */
  contextWindow?: number
  /** Default output cap when known. */
  maxTokens?: number
  /** Accepted input modalities when known. */
  inputModalities?: ModelModality[]
  /** Selectable reasoning efforts when this model exposes them. */
  reasoningEfforts?: string[]
  /** Default reasoning effort when callers omit one. */
  defaultReasoningEffort?: string
  /**
   * Thinking ladder source. `'auto'` (default) follows the ladder the listing
   * publishes (falling back to the per-vendor recommendation when it is silent);
   * `'off'` declares the model as non-reasoning, hiding the selector and keeping
   * `reasoning` out of every request.
   */
  reasoning?: 'auto' | 'off'
  /** Mid-conversation system prompt mode when confirmed. */
  systemPromptUpdate?: SystemPromptUpdate
}

/**
 * Live deployment configuration for the Mojie provider plugin.
 *
 * Every field is a stable volatile reference: settings surfaces can edit it
 * without remounting the plugin, and each request reads the current value.
 */
export interface Config {
  /** Credential reference resolved through the credentials seam or the environment. */
  apiKeyEnv: Volatile<string>
  /** Site root used to build `/v1/models` and `/v1/Responses`. */
  baseURL: Volatile<string>
  /**
   * Explicit model catalog. A non-empty list is authoritative for the selector
   * (discovery only enriches its metadata); an empty list inherits everything
   * the live listing reports, as the Models card's default mode does.
   */
  models: Volatile<MojieModelConfig[]>
  /**
   * Let the per-vendor thinking recommendation fill in when the listing publishes
   * no ladder.
   *
   * Published `reasoning` metadata (levels, disable switch, default) always
   * applies; this switch only stops the guess for a silent listing. An explicit
   * per-model `reasoningEfforts` still wins.
   */
  reasoningDefaults: Volatile<boolean>
  /**
   * Time allowed from sending the request until the response headers arrive.
   * Covers connect, TLS, upload, and upstream queueing: a gateway that keeps the
   * connection open without answering is cut here instead of hanging forever.
   */
  firstByteTimeoutMs: Volatile<number>
  /**
   * Maximum silence between received bytes. Any traffic resets it, including
   * SSE comment heartbeats, so a long generation that keeps streaming is never
   * aborted no matter how long it takes.
   */
  streamIdleTimeoutMs: Volatile<number>
  /**
   * Optional hard cap on the whole exchange, for operational backstops only
   * (`0` disables it). Never the liveness judge: a live stream is bounded by
   * {@link firstByteTimeoutMs} and {@link streamIdleTimeoutMs}.
   */
  requestTimeoutMs: Volatile<number>
  /** Aggregate base64 image payload budget for one request. */
  maxRequestImageBytes: Volatile<number>
  /** Total pixel budget for one derived request image. */
  requestImagePixelBudget: Volatile<number>
  /** Encoded byte target for one derived request image. */
  requestImageMaxBytes: Volatile<number>
  /** Register the native `/v1/media` image tools (`mojie_generate_image`, …). */
  imageTools: Volatile<boolean>
  /** Default image model when a call omits one. */
  imageDefaultModel: Volatile<string>
  /**
   * Image model ids hidden from every image-model list and picker.
   *
   * This is a deployment-level blacklist, deliberately not rendered by the
   * Models card. `listModels()` reads it live, so a profile-patch edit (HMR
   * reloads the profile) or a settings write applies to the next listing
   * without remounting the plugin. It hides models from selection; it does not
   * turn an explicitly requested id into an error.
   *
   * Defaults to {@link DEFAULT_IMAGE_MODEL_BLOCKLIST}; an explicit value
   * replaces that list (including an empty list, which disables the default).
   */
  imageModelBlocklist: Volatile<string[]>
  /**
   * Default image resolution when a call omits one (provider vocabulary, e.g. `2K`).
   */
  imageDefaultResolution: Volatile<string>
  /**
   * Default aspect ratio when a call omits one.
   *
   * Empty means "no default": the request omits `aspect_ratio` and the provider
   * chooses the ratio from the prompt (and, for edits, the reference image).
   */
  imageDefaultAspectRatio: Volatile<string>
  /** Delay between `/v1/media/tasks/{id}` polls. */
  imagePollIntervalMs: Volatile<number>
  /** How long one tool call waits inline before handing the task id back. */
  imageTaskTimeoutMs: Volatile<number>
}

/** Plain values accepted by the resolver. */
export type Options = {
  [K in keyof Config]?: Config[K] extends Volatile<infer T> ? Exclude<T, undefined> : never
}

/** Built-in image model used when the deployment configures none. */
export const DEFAULT_IMAGE_MODEL = 'mojie-nanobanana-2'

/** Built-in image resolution used when the deployment configures none. */
export const DEFAULT_IMAGE_RESOLUTION = '2K'

/**
 * Built-in aspect ratio used when the deployment configures none.
 *
 * Empty is deliberate: there is no default ratio, so the provider decides.
 */
export const DEFAULT_IMAGE_ASPECT_RATIO = ''

/**
 * Image models hidden when a deployment does not configure its own blacklist.
 *
 * These are older image generations the site still lists but that should not be
 * picked by default. An explicit `imageModelBlocklist` replaces this list
 * wholesale, so a deployment can add to it or allow one of these again.
 */
export const DEFAULT_IMAGE_MODEL_BLOCKLIST: readonly string[] = [
  'flux2-pro',
  'mojie-Nanobanana-1',
  'mojie-image-2',
  'flux2-flex',
  'flux2-max',
]

/** Fully defaulted plain configuration used by one request operation. */
export interface ResolvedConfig {
  apiKeyEnv: string
  baseURL: string
  models: MojieModelConfig[]
  reasoningDefaults: boolean
  firstByteTimeoutMs: number
  streamIdleTimeoutMs: number
  requestTimeoutMs: number
  maxRequestImageBytes: number
  requestImagePixelBudget: number
  requestImageMaxBytes: number
  imageTools: boolean
  imageDefaultModel: string
  imageModelBlocklist: string[]
  imageDefaultResolution: string
  imageDefaultAspectRatio: string
  imagePollIntervalMs: number
  imageTaskTimeoutMs: number
}

/**
 * Read the current value behind every volatile reference of a parsed Config.
 * @param config - parsed plugin configuration.
 * @returns plain options for the resolver.
 */
export function plainOptions(config: Config): ResolvedConfig {
  return Object.fromEntries(Object.entries(config).map(([key, value]) => [
    key,
    isVolatile(value) ? value.get() : value,
  ])) as unknown as ResolvedConfig
}

/** Shipped encoded-byte target for one derived request image. */
export const DEFAULT_REQUEST_IMAGE_MAX_BYTES = 2 * 1024 * 1024

/** Shipped total-pixel budget for one derived request image. */
export const DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET = 1024 * 1024

/** Shipped aggregate base64 image budget for one request. */
export const DEFAULT_MAX_REQUEST_IMAGE_BYTES = 20 * 1024 * 1024

/** Smallest rounded budget still treated as an intentional deployment choice. */
const MINIMUM_IMAGE_BUDGET = 1024

/**
 * Everything a budget may spell: optional sign, digits, one decimal point, an
 * exponent, and surrounding spaces.
 */
const NUMERIC_BUDGET_TEXT = /^\s*[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?\s*$/u

/**
 * Any letter apart from the exponent marker, any unit suffix, digit separator,
 * comma or placeholder fragment that must never reach a budget.
 */
const ILLEGAL_BUDGET_CHARS = /[^\d\s.eE+-]/u

/**
 * Read one budget written as text.
 *
 * Only a complete numeric spelling is adopted. Letters and symbols are rejected
 * outright instead of stripped: stripping would turn `4MiB` into `4` and
 * silently discard the operator's intent, while a quoted number (`"2097152"`,
 * which YAML and generated patches produce easily) has exactly one reading.
 * @param value - configured value, possibly text.
 * @returns the number, or undefined when the text is not a complete number.
 */
export function numericText(value: unknown): number | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  if (text.length === 0) return undefined
  if (ILLEGAL_BUDGET_CHARS.test(text)) return undefined
  if (!NUMERIC_BUDGET_TEXT.test(text)) return undefined
  const parsed = Number(text)
  return Number.isFinite(parsed) ? parsed : undefined
}

/** Fallback and floor for one budget that crosses into the attachment seam. */
interface ImageBudgetSpec {
  /** Value used when the configured one cannot serve as a byte/pixel budget. */
  readonly fallback: number
  /** Smallest rounded value still worth honoring. */
  readonly minimum: number
}

const IMAGE_BUDGETS = {
  requestImageMaxBytes: { fallback: DEFAULT_REQUEST_IMAGE_MAX_BYTES, minimum: MINIMUM_IMAGE_BUDGET },
  requestImagePixelBudget: { fallback: DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET, minimum: MINIMUM_IMAGE_BUDGET },
  maxRequestImageBytes: { fallback: DEFAULT_MAX_REQUEST_IMAGE_BYTES, minimum: MINIMUM_IMAGE_BUDGET },
} as const

/** One of the three image budgets the plugin hands to the attachment seam. */
export type ImageBudgetField = keyof typeof IMAGE_BUDGETS

/** A configured budget that had to be repaired before it reached the seam. */
export interface ImageBudgetRepair {
  readonly field: ImageBudgetField
  readonly configured: unknown
  readonly used: number
}

/**
 * Repair one image budget for the attachment seam.
 *
 * The seam validates a request target with
 * `Number.isSafeInteger(value) && value > 0`, so a fractional, missing or
 * out-of-range budget would otherwise fail mid-turn, at the first image, with
 * a message that names neither the plugin nor the field. These fields have no
 * settings surface, so a bad value is repaired instead of blocking the user:
 * a positive safe integer (or its complete numeric text spelling) is used
 * verbatim, a fractional value is rounded down when the result is still a
 * plausible budget, and anything else falls back to the shipped default. Every
 * repair is reported by {@link reportImageBudgetRepairs}, which keeps a mistake
 * diagnosable.
 * @param field - budget being resolved.
 * @param value - configured value, possibly written by an older profile or a tool.
 * @returns the usable budget plus a repair record when one was needed.
 */
export function coerceImageBudget(
  field: ImageBudgetField,
  value: unknown,
): { value: number; repair?: ImageBudgetRepair } {
  const spec = IMAGE_BUDGETS[field]
  const numeric = numericText(value) ?? value
  if (typeof numeric === 'number' && Number.isSafeInteger(numeric) && numeric > 0) return { value: numeric }
  if (typeof numeric === 'number' && Number.isFinite(numeric)) {
    const rounded = Math.floor(numeric)
    if (Number.isSafeInteger(rounded) && rounded >= spec.minimum) {
      return { value: rounded, repair: { field, configured: value, used: rounded } }
    }
  }
  return { value: spec.fallback, repair: { field, configured: value, used: spec.fallback } }
}

/**
 * Every distinct repaired budget reported so far.
 *
 * The resolver runs once per request and once per prepared image, so an
 * unrepaired profile would otherwise repeat the same line endlessly. Keying on
 * the configured value keeps one line per mistake and reports a new line only
 * when the value changes.
 */
const reportedBudgets = new Set<string>()

/**
 * Report each distinct image budget the resolver had to repair.
 * @param report - log sink, typically `ctx.logger.warn`.
 * @param raw - plain configuration before repair.
 */
export function reportImageBudgetRepairs(
  report: (message: string) => void,
  raw: Pick<ResolvedConfig, ImageBudgetField>,
): void {
  for (const field of Object.keys(IMAGE_BUDGETS) as ImageBudgetField[]) {
    const repair = coerceImageBudget(field, raw[field]).repair
    if (repair === undefined) continue
    // Quote text values so `"2097152.5"` cannot be mistaken for a number.
    const shown = typeof repair.configured === 'string'
      ? JSON.stringify(repair.configured)
      : String(repair.configured)
    const key = `${field}:${shown}`
    if (reportedBudgets.has(key)) continue
    reportedBudgets.add(key)
    report(
      `mojie ${field}=${shown} is not a usable positive integer budget; using ${repair.used}.`
      + ` Fix the profile value or remove the field to restore the default.`,
    )
  }
}

const modalitySchema = z.union(['text', 'image'])

const reasoningEffortSchema = z.string()

const modelSchema: z<MojieModelConfig> = z.object({
  id: z.string().required(),
  name: z.string(),
  description: z.string(),
  contextWindow: z.number().min(1),
  maxTokens: z.number().min(1),
  inputModalities: z.array(modalitySchema),
  reasoningEfforts: z.array(reasoningEffortSchema),
  defaultReasoningEffort: reasoningEffortSchema,
  reasoning: z.union(['auto', 'off']),
  systemPromptUpdate: z.union(['in-history']),
})

/**
 * One request-image budget: a number, or its complete numeric text spelling
 * (`"2097152"`), which hand-written and generated patches produce easily.
 *
 * Letters and symbols stay rejected here — a unit suffix such as `2MiB` or a
 * placeholder such as `${MAX}` fails at load instead of being silently misread.
 * @param fallback - shipped default used when the field is absent.
 * @returns the schema for one budget field.
 */
const imageBudget = (fallback: number) => z
  .union([z.number(), z.string().pattern(NUMERIC_BUDGET_TEXT)])
  .default(fallback)
  .volatile()

/**
 * Schemastery configuration schema used by the plugin entry.
 *
 * Every field is volatile because the settings surfaces edit the running
 * profile without remounting the plugin: each request reads the live value.
 */
export const Config = z.object({
  apiKeyEnv: z.string().role('credential-ref').default('MOJIE_API_KEY').volatile(),
  baseURL: z.string().default('https://www.mojieaigc.com').volatile(),
  models: z.array(modelSchema).default([]).volatile(),
  // Thinking: the listing publishes the real per-model ladder, and the vendor
  // recommendation only answers when it is silent. `reasoningDefaults` gates that
  // fallback only. Upstream rejection of a published level is an upstream bug,
  // not a reason to retry without the parameter.
  reasoningDefaults: z.boolean().default(true).volatile(),
  // Wait for response headers at most this long; a silent gateway fails fast.
  firstByteTimeoutMs: z.number().min(1).default(60_000).volatile(),
  // Silence between received bytes; SSE heartbeats count as activity. Long
  // generations are bounded by this, never by their total duration.
  streamIdleTimeoutMs: z.number().min(1).default(90_000).volatile(),
  // Operational backstop only: 0 disables it. Do not use as a liveness judge.
  requestTimeoutMs: z.number().min(0).default(0).volatile(),
  // Image budgets are repaired, never rejected while they are numbers: a refused
  // value would fail the whole plugin row (text requests included). Numeric text
  // is accepted, but letters and symbols still fail at load because a unit
  // cannot be inferred.
  // Request-wide base64 image budget in bytes: positive safe integer, default 20971520 (20 MiB); letters and units rejected.
  maxRequestImageBytes: imageBudget(DEFAULT_MAX_REQUEST_IMAGE_BYTES),
  // Per-image total-pixel budget: positive safe integer, default 1048576 (1024×1024); letters and units rejected.
  requestImagePixelBudget: imageBudget(DEFAULT_REQUEST_IMAGE_PIXEL_BUDGET),
  // Per-image encoded-byte target: positive safe integer, default 2097152 (2 MiB); letters and units rejected.
  requestImageMaxBytes: imageBudget(DEFAULT_REQUEST_IMAGE_MAX_BYTES),
  // Native image generation (`POST /v1/media`). The tools are registered only
  // while `ctx.tools` is mounted, and results are saved into attachments when
  // a durable store exists so the picture renders like a native one.
  imageTools: z.boolean().default(true).volatile(),
  imageDefaultModel: z.string().default(DEFAULT_IMAGE_MODEL).volatile(),
  // Image models hidden from every picker. Intentionally absent from the
  // Models card: the operator edits this in the profile patch (HMR reloads it)
  // or writes it through the settings service. Matching is case-insensitive.
  // The shipped default hides older image generations; an explicit list
  // replaces it, and `[]` opts out of the default.
  imageModelBlocklist: z.array(z.string()).default([...DEFAULT_IMAGE_MODEL_BLOCKLIST]).volatile(),
  // The default resolution follows the tool descriptions, which tell the model
  // to ask for 2K; an omitted flag therefore stays on the same tier.
  imageDefaultResolution: z.string().default(DEFAULT_IMAGE_RESOLUTION).volatile(),
  // Empty = no default ratio: `aspect_ratio` is omitted from the request and the
  // provider picks it from the prompt (and the reference image for edits).
  imageDefaultAspectRatio: z.string().default(DEFAULT_IMAGE_ASPECT_RATIO).volatile(),
  imagePollIntervalMs: z.number().min(100).default(3_000).volatile(),
  imageTaskTimeoutMs: z.number().min(1_000).default(600_000).volatile(),
})

/**
 * Normalize Mojie configuration after schema validation.
 * @param config - validated plain configuration.
 * @returns normalized configuration.
 */
export function normalizeConfig(config: ResolvedConfig): ResolvedConfig {
  const baseURL = normalizeBaseURL(config.baseURL)
  const apiKeyEnv = config.apiKeyEnv.trim()
  if (apiKeyEnv.length === 0) throw new LlmError('mojie apiKeyEnv must be non-empty', 'INVALID_CONFIG')
  const models = config.models.map(normalizeModel)
  const imageDefaultModel = config.imageDefaultModel.trim()
  if (imageDefaultModel.length === 0) throw new LlmError('mojie imageDefaultModel must be non-empty', 'INVALID_CONFIG')
  return {
    ...config,
    baseURL,
    apiKeyEnv,
    models,
    imageDefaultModel,
    // These three cross into DSH's request-image seam, which accepts only a
    // positive safe integer. Repair instead of rejecting, so a value written by
    // an older profile can never fail a turn at the first attached image.
    requestImageMaxBytes: coerceImageBudget('requestImageMaxBytes', config.requestImageMaxBytes).value,
    requestImagePixelBudget: coerceImageBudget('requestImagePixelBudget', config.requestImagePixelBudget).value,
    maxRequestImageBytes: coerceImageBudget('maxRequestImageBytes', config.maxRequestImageBytes).value,
    // Store the canonical form so every listing compares the same way; the
    // Models card never renders this field, so the exact spelling is irrelevant.
    imageModelBlocklist: normalizeImageModelBlocklist(config.imageModelBlocklist ?? DEFAULT_IMAGE_MODEL_BLOCKLIST),
    imageDefaultResolution: config.imageDefaultResolution.trim(),
    imageDefaultAspectRatio: config.imageDefaultAspectRatio.trim(),
  }
}

/**
 * Resolve the live configuration for one request operation.
 *
 * Repairs the three attachment budgets — reporting each distinct bad value once
 * — then returns the fully defaulted configuration. Reporting is diagnostic
 * only, so a log-sink failure never fails a request.
 * @param config - parsed volatile plugin configuration.
 * @param report - optional sink for repaired budget values.
 * @returns normalized configuration for the request.
 */
export function resolveConfig(config: Config, report?: (message: string) => void): ResolvedConfig {
  const raw = plainOptions(config)
  if (report !== undefined) {
    try {
      reportImageBudgetRepairs(report, raw)
    } catch {
      // A diagnostic must never fail a request.
    }
  }
  return normalizeConfig(raw)
}

/**
 * Normalize the hidden image-model blacklist.
 *
 * One id per entry, trimmed and lowercased so a user can paste ids without
 * matching the site's mixed casing exactly. Blank entries are dropped and
 * duplicates collapse, which keeps `listModels()` filtering a plain Set.
 * @param ids - raw configured ids.
 * @returns canonical blacklist ids in first-seen order.
 */
function normalizeImageModelBlocklist(ids: readonly string[]): string[] {
  const seen = new Set<string>()
  const result: string[] = []
  for (const id of ids) {
    const value = id.trim().toLowerCase()
    if (value.length === 0 || seen.has(value)) continue
    seen.add(value)
    result.push(value)
  }
  return result
}

/**
 * Normalize one configured model entry.
 * @param model - validated model entry.
 * @returns normalized model entry.
 */
export function normalizeModel(model: MojieModelConfig): MojieModelConfig {
  const {
    inputModalities: rawInputModalities,
    reasoningEfforts: rawReasoningEfforts,
    defaultReasoningEffort: rawDefaultReasoningEffort,
    reasoning: rawReasoning,
    ...rest
  } = model
  const id = model.id.trim()
  if (id.length === 0) throw new LlmError('mojie model ids must be non-empty', 'INVALID_CONFIG')
  const name = model.name?.trim()
  const description = model.description?.trim()
  // Schemastery materializes an absent array as `[]`. An empty list means the
  // deployment declared no capability at all, so it must stay absent here and
  // let built-in, discovered, or vendor-recommended metadata answer instead.
  const inputModalities = rawInputModalities?.length === 0 ? undefined : rawInputModalities
  const reasoningEfforts = rawReasoningEfforts === undefined || rawReasoningEfforts.length === 0
    ? undefined
    : rawReasoningEfforts.map((effort) => {
      const value = effort.trim()
      if (value.length === 0) throw new LlmError(`mojie model "${id}" has an empty reasoning effort`, 'INVALID_CONFIG')
      return value
    })
  if (reasoningEfforts !== undefined && new Set(reasoningEfforts).size !== reasoningEfforts.length) {
    // DSH rejects duplicate effort ids with INVALID_MODEL_REASONING after the
    // plugin already loaded; fail the config write instead of every request.
    throw new LlmError(`mojie model "${id}" lists a duplicate reasoning effort`, 'INVALID_CONFIG')
  }
  const defaultReasoningEffort = rawDefaultReasoningEffort?.trim()
  if (defaultReasoningEffort !== undefined) {
    if (defaultReasoningEffort.length === 0) {
      throw new LlmError(`mojie model "${id}" has an empty defaultReasoningEffort`, 'INVALID_CONFIG')
    }
    if (!reasoningEfforts?.includes(defaultReasoningEffort)) {
      throw new LlmError(`mojie model "${id}" defaultReasoningEffort must appear in reasoningEfforts`, 'INVALID_CONFIG')
    }
  }
  return {
    ...rest,
    id,
    ...name === undefined || name.length === 0 ? {} : { name },
    ...description === undefined || description.length === 0 ? {} : { description },
    ...inputModalities === undefined ? {} : { inputModalities },
    ...reasoningEfforts === undefined ? {} : { reasoningEfforts },
    ...defaultReasoningEffort === undefined ? {} : { defaultReasoningEffort },
    // `'auto'` is the default, so storing it would only be noise in the Models card.
    ...rawReasoning === 'off' ? { reasoning: 'off' as const } : {},
  }
}

// Endpoint helpers live in the framework-free core so standalone consumers can
// build URLs without this plugin's Schemastery config surface. Re-exported here
// to keep the provider's own import paths stable.
export { managementURL, modelsURL, normalizeBaseURL, responsesURL } from './core/endpoint.js'
