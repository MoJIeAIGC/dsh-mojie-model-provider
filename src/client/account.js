/**
 * Mojie balance surfaces for the Settings page.
 *
 * Two places show the same value: a compact strip inside the Models provider
 * card, and a dedicated `settings.section` page that sits beside the official
 * “账号与余额” page. Both read `GET /mojie-account` — a same-origin route the
 * Host half registers — so the API key never leaves the Host and no Remote
 * namespace has to be added to the build-time Remote set.
 *
 * The presentational views are exported separately from their connected
 * components: the browser half is verified by server-rendering every state.
 *
 * @module @mojieai/dsh-mojie-model-provider/client/account
 */

import { createElement as h, useCallback, useEffect, useRef, useState } from 'react'
import { cls, LinkButton, SecondaryButton } from './native-ui.js'
import { MojieVersionRow } from './update-notice.js'

/** Absolute pathname of the Host route that answers the account read. */
export const ACCOUNT_ROUTE = '/mojie-account'

/** Where the site keeps recharge and usage. */
export const ACCOUNT_SITE_URL = 'https://www.mojieaigc.com'

/** A failed account read, carrying the Host's stable code for copy lookup. */
export class AccountReadError extends Error {
  /**
   * @param {string} message - diagnostic text, shown only for unknown codes.
   * @param {string} [code] - stable code such as `AUTH` or `MISSING_CREDENTIAL`.
   */
  constructor(message, code) {
    super(message)
    this.name = 'AccountReadError'
    this.code = code
  }
}

/**
 * Read the balance through the Host route.
 * @param {{baseURI?: string, signal?: AbortSignal}} [options] - page base (tests pass one) and cancellation.
 * @returns {Promise<{balance: string, username?: string, userId?: string}>} the account.
 */
export async function readMojieAccount(options = {}) {
  const base = options.baseURI ?? (typeof document === 'undefined' ? undefined : document.baseURI)
  if (base === undefined || typeof fetch !== 'function') {
    throw new AccountReadError('当前页面不能读取余额。', 'UNAVAILABLE')
  }
  let response
  try {
    response = await fetch(new URL(ACCOUNT_ROUTE, base), {
      method: 'GET',
      credentials: 'same-origin',
      cache: 'no-store',
      headers: { accept: 'application/json' },
      ...options.signal === undefined ? {} : { signal: options.signal },
    })
  } catch (error) {
    throw new AccountReadError(error instanceof Error ? error.message : String(error), 'TRANSPORT')
  }
  let body
  try {
    body = await response.json()
  } catch {
    body = undefined
  }
  if (body !== undefined && body !== null && body.ok === true) {
    // An answer without a balance is not a zero balance; refuse it here so no
    // surface ever renders an invented number or throws mid-render.
    if (typeof body.account?.balance !== 'string' || body.account.balance.length === 0) {
      throw new AccountReadError('主站没有返回余额。', 'MALFORMED_RESPONSE')
    }
    return body.account
  }
  if (body !== undefined && body !== null && body.ok === false) {
    throw new AccountReadError(body.error?.message ?? '读取余额失败。', body.error?.code)
  }
  // Admission answers are plain text and a composition without a web server has
  // no route at all; both deserve copy a user can act on.
  if (response.status === 401 || response.status === 403) {
    throw new AccountReadError('页面会话已失效。', 'SESSION')
  }
  if (response.status === 404) {
    throw new AccountReadError('当前 Host 没有提供余额接口。', 'NO_ROUTE')
  }
  throw new AccountReadError(`请求失败（HTTP ${String(response.status)}）。`, `HTTP_${String(response.status)}`)
}

/** Copy for the failures a user can act on; anything else shows its own text. */
const FAILURE_COPY = {
  MISSING_CREDENTIAL: '还没有可用的 API Key：到「设置 → 模型 → Mojie」保存一个。',
  INVALID_CREDENTIAL: '保存的 API Key 不可用，请重新保存。',
  AUTH: 'API Key 被主站拒绝，请在「设置 → 模型 → Mojie」重新保存。',
  TIMEOUT: '主站响应超时，稍后重试。',
  TRANSPORT: '连不上主站，检查网络后重试。',
  MALFORMED_RESPONSE: '主站返回的内容无法解析。',
  SESSION: '页面会话已失效，刷新页面后重试。',
  NO_ROUTE: '当前运行的 Host 还没有余额接口：更新插件后需要重启 DSH 再试。',
  UNAVAILABLE: '当前页面不能读取余额。',
}

/** The Models-card strip has one line, so it names only the failure itself. */
const SHORT_FAILURE_COPY = {
  MISSING_CREDENTIAL: '未配置 API Key',
  INVALID_CREDENTIAL: 'API Key 不可用',
  AUTH: 'API Key 被拒绝',
  TIMEOUT: '读取超时',
  TRANSPORT: '连不上主站',
  MALFORMED_RESPONSE: '响应无法解析',
  SESSION: '会话已失效',
  NO_ROUTE: '需重启 DSH',
  UNAVAILABLE: '当前页面不可用',
}

/**
 * Turn one failure into the sentence a user can act on.
 * @param {unknown} error - failure from {@link readMojieAccount}.
 * @returns {string} localized copy.
 */
export function describeAccountFailure(error) {
  return failureCopy(error, FAILURE_COPY, '读取余额失败。')
}

/**
 * Short form of {@link describeAccountFailure} for the one-line card strip.
 * @param {unknown} error - failure from {@link readMojieAccount}.
 * @returns {string} localized copy.
 */
export function describeAccountFailureShort(error) {
  return failureCopy(error, SHORT_FAILURE_COPY, '读取失败')
}

/** Shared code lookup; an unknown code keeps the Host's own message. */
function failureCopy(error, table, fallback) {
  const code = typeof error === 'object' && error !== null ? error.code : undefined
  if (typeof code === 'string' && Object.hasOwn(table, code)) return table[code]
  return error instanceof Error && error.message.length > 0 ? error.message : fallback
}

/** Display name for the account, or `undefined` when the site discloses none. */
function accountName(account) {
  if (typeof account?.username === 'string' && account.username.length > 0) return account.username
  if (typeof account?.userId === 'string' && account.userId.length > 0) return account.userId
  return undefined
}

/** The reported balance, or a placeholder that never claims a value. */
function accountBalance(account) {
  return typeof account?.balance === 'string' && account.balance.length > 0 ? account.balance : '不可用'
}

/**
 * Connected balance read: one fetch on mount, one more per refresh.
 * @returns {{state: {status: 'loading'|'ready'|'failed', account?: object, error?: unknown}, busy: boolean, refresh: () => Promise<void>}} current read.
 */
export function useMojieAccount() {
  const [state, setState] = useState({ status: 'loading' })
  const [busy, setBusy] = useState(true)
  const alive = useRef(true)
  const generation = useRef(0)
  const refresh = useCallback(async () => {
    const id = ++generation.current
    setBusy(true)
    try {
      const account = await readMojieAccount()
      if (alive.current && generation.current === id) setState({ status: 'ready', account })
    } catch (error) {
      if (alive.current && generation.current === id) setState({ status: 'failed', error })
    } finally {
      if (alive.current && generation.current === id) setBusy(false)
    }
  }, [])
  useEffect(() => {
    alive.current = true
    void refresh()
    return () => { alive.current = false }
  }, [refresh])
  return { state, busy, refresh }
}

/**
 * The Settings page body: the balance, the account name, the plugin version, and
 * the actions a reader needs (refresh, check for updates, open the site).
 * @param {{state: object, busy: boolean, onRefresh: () => void, update?: object, ctx?: object}} props - read state, action, the update store, and the browser plugin context.
 * @returns {object} the section element.
 */
export function MojieAccountSectionView({ state, busy, onRefresh, update, ctx }) {
  const ready = state.status === 'ready'
  const name = ready ? accountName(state.account) : undefined
  return h('section', { className: cls.accountSection, 'aria-label': 'Mojie 余额' }, [
    h('div', { key: 'card', className: cls.accountCard }, [
      h('div', { key: 'head', className: cls.accountRow }, [
        h('span', { key: 'title' }, 'Mojie 余额'),
        h('div', { key: 'actions', className: cls.accountActions }, h(SecondaryButton, {
          type: 'button',
          disabled: busy,
          'aria-busy': busy,
          onClick: onRefresh,
        }, busy ? '读取中…' : '刷新')),
      ]),
      h('div', { key: 'balance', className: cls.accountRow }, [
        h('span', { key: 'label', className: cls.accountLabel }, '余额'),
        h('span', { key: 'value', className: cls.accountValue }, [
          h('span', {
            key: 'amount',
            className: cls.accountAmount,
            role: 'status',
            'aria-live': 'polite',
          }, state.status === 'failed' ? '不可用' : ready ? accountBalance(state.account) : '—'),
          h('span', { key: 'unit', className: cls.accountUnit }, '主站原值'),
        ]),
      ]),
      h('div', { key: 'divider', className: cls.divider }),
      h('div', { key: 'meta', className: cls.accountMeta }, [
        h('span', { key: 'who' }, ready && name !== undefined ? `账号：${name}` : ''),
        h('a', {
          key: 'site',
          className: cls.accountLink,
          href: ACCOUNT_SITE_URL,
          target: '_blank',
          rel: 'noreferrer noopener',
        }, '充值与明细'),
      ]),
      // The installed version and the one action that can ask the platform for a
      // newer release, or take it once it is known: the same store the reminder
      // uses, so every surface agrees.
      h(MojieVersionRow, { key: 'version', update, ctx }),
      state.status === 'failed'
        ? h('p', { key: 'error', className: cls.balanceError, role: 'alert' }, describeAccountFailure(state.error))
        : null,
    ]),
  ])
}

/**
 * Settings section body, connected to the Host route.
 * @param {{update?: object, ctx?: object}} [props] - the page's update store and plugin context.
 * @returns {object} the section element.
 */
export function MojieAccountSection({ update, ctx } = {}) {
  const { state, busy, refresh } = useMojieAccount()
  return h(MojieAccountSectionView, {
    state,
    busy,
    update,
    ctx,
    onRefresh: () => { void refresh() },
  })
}

/**
 * Compact strip for the Models provider card: the same read, one line.
 * @param {{state: object, busy: boolean, onRefresh: () => void}} props - read state and action.
 * @returns {object} the strip element.
 */
export function MojieAccountStripView({ state, busy, onRefresh }) {
  const ready = state.status === 'ready'
  const text = ready
    ? accountBalance(state.account)
    : state.status === 'failed' ? describeAccountFailureShort(state.error) : '读取中…'
  return h('div', { className: cls.balance, role: 'group', 'aria-label': 'Mojie 账户余额' }, [
    h('span', { key: 'label' }, '账户余额'),
    h('span', {
      key: 'value',
      className: ready ? cls.balanceValue : cls.balanceError,
      role: 'status',
      'aria-live': 'polite',
    }, text),
    h(LinkButton, {
      key: 'action',
      type: 'button',
      className: cls.balanceRetry,
      disabled: busy,
      onClick: onRefresh,
    }, ready ? '刷新' : '重试'),
  ])
}

/**
 * Connected strip for the provider card.
 * @returns {object} the strip element.
 */
export function MojieAccountStrip() {
  const { state, busy, refresh } = useMojieAccount()
  return h(MojieAccountStripView, {
    state,
    busy,
    onRefresh: () => { void refresh() },
  })
}

/**
 * Wall-clock glyph for the section's nav row.
 *
 * Without this seat the shell falls back to the generic settings gear, which
 * would make “Mojie 余额” indistinguishable from 通用 at a glance.
 * @param {{size?: number, active?: boolean}} props - pixel size handed by the shell.
 * @returns {object} the SVG element.
 */
export function MojieSettingsIcon({ size = 16 }) {
  return h('svg', {
    width: size,
    height: size,
    viewBox: '0 0 16 16',
    fill: 'none',
    'aria-hidden': 'true',
    focusable: 'false',
  }, [
    h('rect', {
      key: 'body',
      x: 2,
      y: 3.75,
      width: 12,
      height: 9,
      rx: 2.25,
      stroke: 'currentColor',
      strokeWidth: 1.2,
    }),
    h('path', {
      key: 'clasp',
      d: 'M14 7.25h-2.4a1.5 1.5 0 0 0 0 3H14',
      stroke: 'currentColor',
      strokeWidth: 1.2,
      strokeLinecap: 'round',
    }),
    h('circle', { key: 'coin', cx: 11.6, cy: 8.75, r: 0.7, fill: 'currentColor' }),
  ])
}

/**
 * Register the Settings page and its nav glyph while the shell's section list is
 * mounted.
 *
 * `order: -5` keeps the balance page immediately after the official
 * “账号与余额” page (-10) and before General (0): the two money pages read as
 * one group. The label names the value (“余额”), not an account, so it cannot be
 * mistaken for a second DeepSeek account page.
 * @param {object} ctx - browser plugin context.
 * @param {{update?: object}} [options] - the page's update store, shared with the reminder.
 * @returns {() => void} the disposer that removes both registrations.
 */
export function registerMojieAccountSection(ctx, { update } = {}) {
  // A small wrapper keeps the store and context out of the slot descriptor: the
  // section slot passes no props of its own, and `register` needs the component.
  const Section = update === undefined
    ? MojieAccountSection
    : () => h(MojieAccountSection, { update, ctx })
  const disposeIcon = ctx.slots.inject('settings.section.icon', () => ctx.slots.register({
    name: 'settings.section.icon',
    id: 'mojie',
  }, MojieSettingsIcon))
  const disposeSection = ctx.slots.inject('settings.section', () => ctx.slots.register({
    name: 'settings.section',
    id: 'mojie',
    order: -5,
    label: () => 'Mojie 余额',
  }, Section))
  return () => {
    try { disposeSection() } finally { disposeIcon() }
  }
}
