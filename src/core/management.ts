import { LlmError } from '@deepseek-ai/dsh-llm'
import { mojieAuthHeaders } from './auth.js'
import { managementURL, normalizeBaseURL } from './endpoint.js'
import { providerError } from '../transport.js'

/**
 * Mojie `/v1/management` client: the account an API key belongs to.
 *
 * The endpoint is a single read-only `GET` that answers with the account behind
 * the bearer key — `{ userId, username, phone, balance }` — so a tool or a
 * slash command can tell a user how much balance is left before a request
 * fails with 402, without opening the website. It shares the credential and the
 * error taxonomy with {@link MojieClient}, but nothing else: opening a chat
 * stream is never part of an account read.
 *
 * Framework-free like the rest of `core`, so a script, a test, or another
 * plugin can own the capability without mounting the provider plugin.
 *
 * @module @mojieai/dsh-mojie-model-provider/core/management
 */

/**
 * The account behind the current API key, as `GET /v1/management` reports it.
 *
 * Every field is optional except the balance: the balance is what the endpoint
 * exists for, and a deployment that answers without one answered nothing
 * usable. Identity fields stay optional so a stricter or older deployment that
 * discloses less is still readable.
 */
export interface MojieAccount {
  /**
   * Spendable balance, exactly as the endpoint spelled it (a decimal string
   * such as `"2645.35"`), in the platform's own billing unit.
   *
   * Kept as text rather than parsed into a number: the plugin reports what the
   * site reports, so rounding or a unit guess can never make the number here
   * disagree with the account console the user is comparing against.
   */
  readonly balance: string
  /** Account id (`userId`), when the deployment discloses one. */
  readonly userId?: string
  /** Account name (`username`), when the deployment discloses one. */
  readonly username?: string
  /**
   * Bound phone number as reported, with an empty string collapsed to absent.
   *
   * This stays on the value for callers that own a deliberate identity display.
   * The plugin's own tool and command drop it: a balance read is no reason to
   * put a phone number into model context or a conversation row.
   */
  readonly phone?: string
}

/** Construction options for {@link MojieManagementClient}. */
export interface MojieManagementClientOptions {
  /** Mojie site root, or the same root with a trailing `/v1`. */
  readonly baseURL: string
  /** Raw API key. Never logged; passed only as a bearer header. */
  readonly apiKey: string
  /**
   * Whole-exchange deadline for one account read, in milliseconds; defaults to
   * {@link DEFAULT_MANAGEMENT_TIMEOUT_MS}. One number is enough here: unlike a
   * model stream there is no long generation to keep alive, only a small JSON
   * document that either arrives promptly or never will.
   */
  readonly timeoutMs?: number
  /** Fetch implementation, injectable for tests and custom transports. */
  readonly fetch?: typeof fetch
}

/**
 * Deadline for one `/v1/management` read when the caller sets none.
 *
 * Fifteen seconds is generous for a cached JSON read while still short enough
 * that a hung gateway cannot leave a slash command spinning.
 */
export const DEFAULT_MANAGEMENT_TIMEOUT_MS = 15_000

/**
 * Read-only client for the Mojie account endpoints.
 *
 * Every failure is surfaced as an {@link LlmError}: `AUTH` / `QUOTA` / … from
 * the provider envelope, `TRANSPORT` for a connection failure, `TIMEOUT` for a
 * deadline, `ABORTED` for caller cancellation, and `MALFORMED_RESPONSE` for an
 * answer without a usable balance.
 */
export class MojieManagementClient {
  private readonly baseURL: string

  /**
   * @param options - endpoint, credential, and read deadline.
   * @throws {LlmError} `INVALID_CONFIG` for an unusable endpoint, `MISSING_CREDENTIAL` for an empty key.
   */
  constructor(private readonly options: MojieManagementClientOptions) {
    this.baseURL = normalizeBaseURL(options.baseURL)
    if (options.apiKey.trim().length === 0) {
      throw new LlmError('mojie management client requires a non-empty API key', 'MISSING_CREDENTIAL')
    }
  }

  /** Canonical site root. */
  get siteURL(): string {
    return this.baseURL
  }

  /** `GET` target for the account read. */
  get accountEndpoint(): string {
    return managementURL(this.baseURL)
  }

  /**
   * Read the account behind this client's key.
   *
   * No caching: the balance is exactly what the user is asking about, so a
   * remembered value would only be able to be wrong.
   * @param signal - optional caller cancellation, composed with the deadline.
   * @returns the normalized account, with the balance as reported.
   * @throws {LlmError} on any classified failure (see the class docs).
   */
  async getAccount(signal?: AbortSignal): Promise<MojieAccount> {
    const fetchImpl = this.options.fetch ?? fetch
    const timeoutMs = this.options.timeoutMs ?? DEFAULT_MANAGEMENT_TIMEOUT_MS
    // Read through a call: TypeScript narrows a direct `signal?.aborted === true`
    // check for the rest of the scope, which would flag the later checks as
    // unreachable even though an await can abort in between.
    const cancelled = (): boolean => signal?.aborted === true
    if (cancelled()) throw new LlmError('Mojie account request aborted', 'ABORTED')
    // Credential validation can touch the host's credential seam, so it runs
    // before the deadline starts: the deadline bounds the exchange with the
    // platform, not the plugin's own setup.
    const headers = await mojieAuthHeaders(this.options.apiKey, {
      headers: { 'accept': 'application/json' },
    })
    if (cancelled()) throw new LlmError('Mojie account request aborted', 'ABORTED')

    const deadline = new AbortController()
    let timedOut = false
    const timer = setTimeout(() => {
      timedOut = true
      deadline.abort()
    }, timeoutMs)
    const requestSignal = signal === undefined ? deadline.signal : AbortSignal.any([signal, deadline.signal])

    let response: Response
    let text: string
    try {
      response = await fetchImpl(this.accountEndpoint, {
        method: 'GET',
        signal: requestSignal,
        redirect: 'error',
        headers,
      })
      text = await response.text()
    } catch (cause) {
      // The caller's own abort is reported as such even when the deadline fired
      // in the same tick: the caller asked to stop, so it owns the outcome.
      if (cancelled()) {
        throw new LlmError('Mojie account request aborted', 'ABORTED', { cause: cause as Error })
      }
      if (timedOut) {
        throw new LlmError(`Mojie account request timed out after ${timeoutMs}ms`, 'TIMEOUT', { cause: cause as Error })
      }
      throw new LlmError('Mojie account transport failed', 'TRANSPORT', { cause: cause as Error })
    } finally {
      clearTimeout(timer)
    }

    let body: unknown
    try {
      body = text.length === 0 ? undefined : JSON.parse(text)
    } catch (cause) {
      // A failed request may answer with a non-JSON page; the status still
      // carries the real diagnosis, so classify that first.
      if (!response.ok) throw providerError(undefined, response.status, response.headers)
      throw new LlmError('Mojie /v1/management did not answer with JSON', 'MALFORMED_RESPONSE', { cause: cause as Error })
    }
    if (!response.ok) throw providerError(body, response.status, response.headers)
    return normalizeAccount(body)
  }
}

/** Narrow a decoded JSON value to an object. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/**
 * Normalize one `/v1/management` payload.
 *
 * The live endpoint answers with the account object itself. A `{ code, message,
 * data }` envelope is unwrapped too, because that is how this site already
 * wraps its media and model listings; a deployment that adopts the same shape
 * must not turn every balance read into a malformed-response error.
 */
function normalizeAccount(body: unknown): MojieAccount {
  if (!isRecord(body)) throw new LlmError('Mojie /v1/management returned no account object', 'MALFORMED_RESPONSE')
  const record = isRecord(body.data) ? body.data : body
  const balance = readBalance(record.balance)
  if (balance === undefined) {
    throw new LlmError('Mojie /v1/management returned no usable balance', 'MALFORMED_RESPONSE')
  }
  const userId = readText(record.userId)
  const username = readText(record.username)
  const phone = readText(record.phone)
  return {
    balance,
    ...userId === undefined ? {} : { userId },
    ...username === undefined ? {} : { username },
    ...phone === undefined ? {} : { phone },
  }
}

/**
 * Read the balance field: a decimal string, or a number for a deployment that
 * sends JSON numerics. A non-finite number or an empty string is no balance.
 */
function readBalance(value: unknown): string | undefined {
  if (typeof value === 'number') return Number.isFinite(value) ? String(value) : undefined
  return readText(value)
}

/** Read one optional text field, trimming it and collapsing blanks to absent. */
function readText(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text.length === 0 ? undefined : text
}
