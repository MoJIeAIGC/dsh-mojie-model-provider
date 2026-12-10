import type { Context } from '@deepseek-ai/cordis'
import { defineTool } from '@deepseek-ai/dsh-tools'
import type { MojieAccount } from '../core/management.js'

/**
 * Native account tool registered on `ctx.tools`: one read-only
 * `GET /v1/management`, so the assistant can answer "余额还有多少" with the
 * platform's own number instead of guessing from a failed request.
 *
 * It is deliberately separate from the image tools: a balance read has nothing
 * to do with image generation, works while `imageTools` is off, and must stay
 * available when an image call is the very thing that failed with 402.
 *
 * The tool value carries the balance and the disclosed identity, never the
 * phone number: the account read exists to answer a funding question, and
 * putting a phone number into a model request is a privacy cost with no
 * benefit to the caller.
 *
 * @module @mojieai/dsh-mojie-model-provider/tools/account
 */

/** Host wiring the account tool needs. */
export interface MojieAccountToolOptions {
  /**
   * Read the account behind the live configuration and credential.
   *
   * Resolved per call, so a key saved through the Models card applies to the
   * next read without remounting the plugin; the signal cancels the read.
   */
  readonly account: (signal?: AbortSignal) => Promise<MojieAccount>
}

/** Canonical value of one `mojie_account` call. */
const ACCOUNT_VALUE = {
  type: 'object' as const,
  additionalProperties: false,
  properties: {
    balance: { type: 'string' as const, required: true as const },
    user_id: { type: 'string' as const },
    username: { type: 'string' as const },
  },
}

/** Render one account as the conversation row's text. */
function accountText(value: { balance: string; user_id?: string; username?: string }): string {
  const name = value.username ?? 'this API key'
  const id = value.user_id === undefined ? '' : ` (${value.user_id})`
  return `Mojie account: ${name}${id}\nBalance: ${value.balance}`
}

/**
 * Register the native Mojie account tool on the calling context's `ctx.tools`.
 *
 * Mount this inside `ctx.inject(['tools'], …)` so the tool exists only where the
 * tool registry does.
 * @param ctx - context carrying the `tools` service.
 * @param options - account reader bound to the live configuration and credential.
 */
export function registerAccountTools(ctx: Context, options: MojieAccountToolOptions): void {
  ctx.tools.register(defineTool({
    name: 'mojie_account',
    description: 'Read the Mojie account behind the configured API key: its spendable balance and, when the platform discloses them, its id and name. Use it when the user asks how much balance or credit is left, when a request failed with 402 or a quota error, or to name the account in use. Read-only: one GET, nothing is generated and no setting changes. The balance is reported as text exactly as the platform states it — quote it rather than rounding it, and do not assume a currency.',
    parameters: {},
    output: {
      schema: ACCOUNT_VALUE,
      render: (_args, value) => [{ type: 'text', text: accountText(value) }],
    },
    isConcurrencySafe: () => true,
    async execute(_args, exec) {
      const account = await options.account(exec.signal)
      return {
        balance: account.balance,
        ...account.userId === undefined ? {} : { user_id: account.userId },
        ...account.username === undefined ? {} : { username: account.username },
      }
    },
  }))
}
