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

/** The peer the web server already admitted for this request. */
interface PeerLike {
  readonly principal: { readonly kind: string }
}

/**
 * Whether a third handler argument really is an admitted peer.
 *
 * DSH 0.3.0 (and every host since the route-admission gate) passes the peer;
 * hosts before that gate call the handler with two arguments. A third value of
 * any other shape is not treated as an admission, so the route falls back to
 * asking Connection rather than trusting an unknown argument.
 */
function isPeerLike(value: unknown): value is PeerLike {
  if (typeof value !== 'object' || value === null) return false
  const principal = (value as { principal?: unknown }).principal
  return typeof principal === 'object' && principal !== null
    && typeof (principal as { kind?: unknown }).kind === 'string'
}

/** Route shape the DSH web server accepts (structurally `WebRoute`). */
interface WebRouteLike {
  readonly kind: 'exact' | 'prefix'
  readonly path: string
  /**
   * DSH 0.3.0 admits the request in the web server and hands the handler the
   * server-owned peer as a third argument; older hosts call it with two.
   */
  readonly handler: (
    req: IncomingMessage,
    res: ServerResponse,
    peer?: PeerLike,
  ) => void | Promise<void>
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
  /** Diagnostic sink for an unexpected route failure (the host logger). */
  readonly warn?: (message: string) => void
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
        handler: (req, res, peer) => handleAccount(req, res, connection, options, peer),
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
  admittedPeer?: PeerLike,
): Promise<void> {
  try {
    // The web server already admitted this request when it passes a peer; asking
    // Connection a second time is only the fallback for hosts that call the
    // handler with two arguments. Re-admission is what a 0.3.0 request does not
    // need, and an exception there would otherwise escape to the web server's
    // generic 400 answer.
    const admission: PeerAdmissionLike = isPeerLike(admittedPeer)
      ? { peer: admittedPeer }
      : connection.admit(req)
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
    // Nothing on this route may throw into the web server: its catch-all
    // answers a bare 400 that names neither the plugin nor the cause. Every
    // failure becomes a JSON answer the page can describe.
    const message = error instanceof Error ? error.message : String(error)
    options.warn?.(`mojie: account route failed: ${message}`)
    if ((res as { headersSent?: boolean }).headersSent === true) {
      (res as { destroy?: () => void }).destroy?.()
      return
    }
    sendJson(res, 502, {
      ok: false,
      error: {
        code: errorCode(error),
        message,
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
