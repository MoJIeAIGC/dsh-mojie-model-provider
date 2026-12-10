import type { IncomingMessage, ServerResponse } from 'node:http'
import type { Context } from '@deepseek-ai/cordis'
import type { MojieAccount } from './core/management.js'

/**
 * Same-origin bridge from the Settings page to the account read.
 *
 * The browser half needs the balance, but the API key lives on the Host and must
 * never reach the page. A third-party client plugin cannot add a Remote
 * namespace (that set is fixed at build time in `@deepseek-ai/dsh-api-remotes`),
 * so the supported path is the one `@mojieai/dsh-selfmedia` already takes: a
 * route on the DSH web server, admitted by the Connection service, fetched
 * same-origin with the page's own session cookie.
 *
 * The route is deliberately tiny and read-only: `GET /mojie-account` answers
 * `{ ok: true, account }` or `{ ok: false, error }`. It never returns the
 * credential or the account's phone number.
 *
 * @module @mojieai/dsh-mojie-model-provider/account-route
 */

/** Absolute pathname the browser half reads. */
export const ACCOUNT_ROUTE = '/mojie-account'

/** Route shape the DSH web server accepts (structurally `WebRoute`). */
interface WebRouteLike {
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  readonly handler: (req: IncomingMessage, res: ServerResponse) => void | Promise<void>
}

/** The one web-server capability this route borrows. */
interface WebServerLike {
  register(route: WebRouteLike): () => void
}

/** Admission answer, matching the Connection service's `PeerAdmission`. */
type PeerAdmissionLike =
  | { readonly peer: { readonly principal: { readonly kind: string } } }
  | { readonly rejection: 401 | 403 }

/** The one Connection capability this route borrows. */
interface ConnectionLike {
  admit(request: IncomingMessage): PeerAdmissionLike
}

/** Host wiring the route needs. */
export interface MojieAccountRouteOptions {
  /** Read the account behind the live configuration and credential. */
  readonly account: (signal?: AbortSignal) => Promise<MojieAccount>
}

/**
 * Register the account route while a DSH web server and Connection service are
 * mounted; both are optional, so a composition without them keeps the tool and
 * the slash command and simply has no Settings page to serve.
 * @param ctx - plugin context.
 * @param options - account reader bound to the live credential.
 */
export function registerAccountRoute(ctx: Context, options: MojieAccountRouteOptions): void {
  ctx.inject(['webServer', 'connection'], (scoped) => {
    const webServer = scoped.get('webServer') as unknown as WebServerLike | undefined
    const connection = scoped.get('connection') as unknown as ConnectionLike | undefined
    if (webServer === undefined || connection === undefined) return
    scoped.effect(
      () => webServer.register({
        kind: 'exact',
        path: ACCOUNT_ROUTE,
        handler: (req, res) => handleAccount(req, res, connection, options),
      }),
      'mojie: account route',
    )
  })
}

/**
 * Answer one account read.
 *
 * Admission is delegated to Connection, exactly like the Host's own routes: the
 * page's session cookie (Web) or the Desktop forwarder's cookie carries the
 * request, and only the owner principal may read an account.
 */
async function handleAccount(
  req: IncomingMessage,
  res: ServerResponse,
  connection: ConnectionLike,
  options: MojieAccountRouteOptions,
): Promise<void> {
  const admission = connection.admit(req)
  if ('rejection' in admission) {
    // No body and no detail: an unauthenticated caller learns nothing.
    sendText(res, admission.rejection, admission.rejection === 401 ? 'unauthorized' : 'forbidden')
    return
  }
  if (admission.peer.principal.kind !== 'owner') {
    sendText(res, 403, 'forbidden')
    return
  }
  if ((req.method ?? 'GET').toUpperCase() !== 'GET') {
    res.writeHead(405, { allow: 'GET', 'cache-control': 'no-store' })
    res.end()
    return
  }
  try {
    const account = await options.account()
    sendJson(res, 200, {
      ok: true,
      account: {
        balance: account.balance,
        ...account.userId === undefined ? {} : { userId: account.userId },
        ...account.username === undefined ? {} : { username: account.username },
      },
    })
  } catch (error) {
    // The balance is unchanged by a failed read, so the page shows the failure
    // and keeps its last known value rather than inventing a zero.
    sendJson(res, 502, {
      ok: false,
      error: {
        code: errorCode(error),
        message: error instanceof Error ? error.message : String(error),
      },
    })
  }
}

/** Stable code for the browser's copy lookup, falling back to a generic one. */
function errorCode(error: unknown): string {
  if (typeof error === 'object' && error !== null && 'code' in error) {
    const code = (error as { code: unknown }).code
    if (typeof code === 'string' && code.length > 0) return code
  }
  return 'ACCOUNT_READ_FAILED'
}

/** One JSON answer; account data is never cacheable. */
function sendJson(res: ServerResponse, status: number, value: unknown): void {
  const body = JSON.stringify(value)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(Buffer.byteLength(body)),
    'cache-control': 'no-store',
    'x-content-type-options': 'nosniff',
  })
  res.end(body)
}

/** One plain-text answer for admission failures. */
function sendText(res: ServerResponse, status: number, text: string): void {
  res.writeHead(status, {
    'content-type': 'text/plain; charset=utf-8',
    'content-length': String(Buffer.byteLength(text)),
    'cache-control': 'no-store',
  })
  res.end(text)
}
