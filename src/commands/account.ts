import type { Context } from '@deepseek-ai/cordis'
import type { CommandRuntime } from '@deepseek-ai/dsh-commands'
import type { MojieAccount } from '../core/management.js'

/**
 * `/mojie` — the human entry for the account read.
 *
 * A slash command runs without a model turn, so this answers "余额还有多少"
 * (and, more usefully, confirms that a 402 really is a funding problem) even
 * when every model call is failing. It reads `GET /v1/management` and prints
 * the platform's own number; it creates no task and changes no setting.
 *
 * The phone number the endpoint may disclose is deliberately not printed: the
 * question is about balance, and a conversation row is not the place for an
 * account's phone number.
 *
 * @module @mojieai/dsh-mojie-model-provider/commands/account
 */

/** Command name without the leading slash. */
export const ACCOUNT_COMMAND_NAME = 'mojie'

/** Host wiring the command needs. */
export interface AccountCommandOptions {
  /** Read the account behind the live configuration and credential. */
  readonly account: (signal?: AbortSignal) => Promise<MojieAccount>
}

/**
 * Register `/mojie` on the calling context's `ctx.commands`.
 * @param ctx - context carrying the `commands` service.
 * @param options - account reader bound to the live configuration and credential.
 */
export function registerAccountCommand(ctx: Context, options: AccountCommandOptions): void {
  const commands: CommandRuntime = ctx.commands
  commands.register({
    name: ACCOUNT_COMMAND_NAME,
    description: '💰 查看 Mojie 账户余额与账号（只读，不会创建生成任务）',
    input: { hint: '（直接回车＝查余额）| help' },
    async handler({ rawInput, signal }) {
      const input = rawInput.trim().toLowerCase()
      // Grammar words never touch the network: help must answer even when the
      // site is unreachable, and anything else is a typo the user can fix.
      if (input === 'help' || input === '-h' || input === '--help') return { kind: 'success', text: usage() }
      if (input.length > 0) {
        return { kind: 'error', text: `不认识的参数 "${rawInput.trim()}"。\n${usage()}` }
      }
      try {
        return { kind: 'success', text: summary(await options.account(signal)) }
      } catch (error) {
        return { kind: 'error', text: `查询 Mojie 账户失败：${describeError(error)}` }
      }
    },
  })
}

/** Help text for `/mojie help` and for an unrecognized argument. */
function usage(): string {
  return [
    'Mojie 账户查询（只读）：',
    '  /mojie        查看账户余额与账号',
    '  /mojie help   显示这段帮助',
    '余额查询不经过模型，也不创建生成任务；充值与消费明细请到 https://www.mojieaigc.com',
  ].join('\n')
}

/** Render one account as the command's chat text. */
function summary(account: MojieAccount): string {
  const lines: string[] = []
  if (account.username !== undefined) lines.push(`Mojie 账户：${account.username}`)
  else if (account.userId !== undefined) lines.push(`Mojie 账户 ID：${account.userId}`)
  else lines.push('Mojie 账户：（主站没有返回账号信息）')
  lines.push(`余额：${account.balance}`)
  lines.push('这条只读查询不会创建生成任务，也不改动任何设置。')
  return lines.join('\n')
}

/** Turn one failure into a line that names the fix, when the class is known. */
function describeError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error)
  const code = typeof error === 'object' && error !== null && 'code' in error
    ? String((error as { code: unknown }).code)
    : undefined
  switch (code) {
    case 'AUTH':
      return `${message}（API Key 被拒绝：回主站「我的APIKEY」重新复制，再到 设置 → 模型 → Mojie 保存一次）`
    case 'MISSING_CREDENTIAL':
    case 'INVALID_CREDENTIAL':
      return `${message}（设置 → 模型 → Mojie 里还没有可用的 API Key）`
    case 'TIMEOUT':
    case 'TRANSPORT':
      return `${message}（连不上主站，检查网络后重试）`
    default:
      return message
  }
}
