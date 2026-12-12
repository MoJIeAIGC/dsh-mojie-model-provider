/**
 * Plugin update check for the Mojie provider.
 *
 * DSH's plugin manager checks for updates only while the Plugins page is open,
 * so a plugin that wants to remind its users has to look at its own published
 * version. The Mojie platform publishes that version on its public update API —
 * `GET /v1/softupdates` for the version and `POST /v1/software/events` for the
 * three facts the platform cannot see on its own (install success, login
 * success, download started) — and this module is the browser half of that
 * integration: it derives both endpoints from one base URL, compares the answer
 * with the version this build was made from, reports the events the contract
 * asks for, and keeps the outcome in `localStorage` so the reminder survives a
 * reload without asking again.
 *
 * Every network path here is best-effort. No network, a deployment without the
 * endpoints yet, or a malformed answer only means "no reminder" or "no event
 * counted", never an error in a Session.
 *
 * @module @mojieai/dsh-mojie-model-provider/client/update-check
 */

/** The software code the platform's update API knows this plugin by. */
export const SOFTWARE_CODE = 'dsh-mojie-model-provider'

/** npm package this plugin is published as. */
export const PACKAGE_NAME = '@mojieai/dsh-mojie-model-provider'

/**
 * Base URL the update endpoints are derived from.
 *
 * It is deliberately a root, not a URL: {@link softUpdatesURL} and
 * {@link softwareEventsURL} append their own path, so moving a build between
 * deployments is one value instead of two URLs. It is also independent of the
 * provider's configurable `baseURL`: the update API belongs to the platform that
 * publishes the plugin, not to the endpoint a user pointed their API key at.
 *
 * The platform site, spelled the way the rest of the plugin spells it. A
 * development build can still point elsewhere with `MOJIE_UPDATE_BASE` at build
 * time.
 */
export const DEFAULT_UPDATE_BASE_URL = 'https://www.mojieaigc.com'

/** Effective base URL: `MOJIE_UPDATE_BASE` when the build set one, else the platform site. */
export const UPDATE_BASE_URL = typeof __MOJIE_UPDATE_BASE__ === 'string' && __MOJIE_UPDATE_BASE__.length > 0
  ? __MOJIE_UPDATE_BASE__
  : DEFAULT_UPDATE_BASE_URL

/**
 * Registries asked when the platform answers nothing.
 *
 * The platform is authoritative for the reminder, but a deployment that has not
 * shipped the update endpoints yet must not make the plugin forget it can check
 * npm directly. A *successful* platform answer — including "no updates for this
 * software" — never falls back; only a failed or unusable one does.
 */
export const REGISTRIES = [
  'https://registry.npmjs.org',
  'https://registry.npmmirror.com',
]

/** Public package page, used by the reminder dialog. */
export const PACKAGE_PAGE = 'https://www.npmjs.com/package/@mojieai/dsh-mojie-model-provider'

/** Version this browser bundle was built from, injected by `scripts/build-client.mjs`. */
export const pluginVersion = typeof __MOJIE_VERSION__ === 'string' && __MOJIE_VERSION__.length > 0
  ? __MOJIE_VERSION__
  : '0.0.0'

/**
 * Event codes the platform counts, from the integration contract.
 *
 * The platform does not accept an `action` string: a client reports objective
 * facts and the platform infers the rest.
 */
export const EVENT = {
  /** The plugin was just installed (first install, or an upgrade finished). */
  install: 1,
  /** A user signed in to the platform account. */
  login: 2,
  /** A user started downloading the newer release. */
  download: 3,
}

/** `localStorage` key prefix shared by every stored field. */
const STORAGE_PREFIX = 'mojie.update.'

/** A successful check older than this asks again. */
const DEFAULT_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000

/** A failed check older than this tries again. */
const DEFAULT_RETRY_INTERVAL_MS = 60 * 60 * 1000

/** Deadline for one update read or one event post. */
const DEFAULT_TIMEOUT_MS = 8_000

/** Delay before the first check, so it never competes with the first render. */
const DEFAULT_FIRST_DELAY_MS = 2_500

/** Upper bound on the account read that fills the request's `userId`. */
const DEFAULT_USER_ID_TIMEOUT_MS = 5_000

/**
 * How long a check waits for the account id before asking anyway.
 *
 * The reminder matters more than the statistics it is counted in: a stalled
 * account read must not be able to delay the one thing the user is waiting for.
 */
const DEFAULT_USER_ID_WAIT_MS = 1_200

/** Strict SemVer 2.0.0, with build metadata accepted and ignored. */
const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/u

/**
 * Parse one version into comparable parts.
 * @param {string} text - version such as `0.3.2` or `0.4.0-rc.1`.
 * @returns {{major: number, minor: number, patch: number, prerelease: string[]} | undefined} the parts, or `undefined` when unparsable.
 */
export function parseVersion(text) {
  if (typeof text !== 'string') return undefined
  const match = SEMVER.exec(text.trim())
  if (match === null) return undefined
  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
    prerelease: match[4] === undefined ? [] : match[4].split('.'),
  }
}

/**
 * Compare two versions by SemVer precedence.
 * @param {string} left - first version.
 * @param {string} right - second version.
 * @returns {-1 | 0 | 1 | undefined} `<0` when `left` is older, `0` when equal, `>0` when newer, `undefined` when either is unparsable.
 */
export function compareVersions(left, right) {
  const a = parseVersion(left)
  const b = parseVersion(right)
  if (a === undefined || b === undefined) return undefined
  for (const field of ['major', 'minor', 'patch']) {
    if (a[field] !== b[field]) return a[field] < b[field] ? -1 : 1
  }
  if (a.prerelease.length === 0 && b.prerelease.length === 0) return 0
  // A release outranks any prerelease of the same numbers.
  if (a.prerelease.length === 0) return 1
  if (b.prerelease.length === 0) return -1
  const length = Math.max(a.prerelease.length, b.prerelease.length)
  for (let index = 0; index < length; index++) {
    const x = a.prerelease[index]
    const y = b.prerelease[index]
    // A shorter prerelease list has lower precedence when every shared part matches.
    if (x === undefined) return -1
    if (y === undefined) return 1
    if (x === y) continue
    const numericX = /^\d+$/u.test(x)
    const numericY = /^\d+$/u.test(y)
    if (numericX && numericY) return Number(x) < Number(y) ? -1 : 1
    // Numeric identifiers sort below alphanumeric ones.
    if (numericX) return -1
    if (numericY) return 1
    return x < y ? -1 : 1
  }
  return 0
}

/**
 * Whether `candidate` is a strictly newer release than `current`.
 * @param {string} candidate - published version.
 * @param {string} current - installed version.
 * @returns {boolean} true when the candidate is newer.
 */
export function isNewerVersion(candidate, current) {
  const order = compareVersions(candidate, current)
  return order !== undefined && order > 0
}

/**
 * Spell a version the way the platform accepts it, or `undefined`.
 *
 * The platform treats an unparsable `version` as "no version provided", which
 * silently changes how a request is counted, so a build metadata suffix is
 * dropped and a leading `v` removed here rather than sent and misread.
 * @param {string} text - version as the build or the registry spelled it.
 * @returns {string | undefined} `major.minor.patch[-prerelease]`, or `undefined` when unparsable.
 */
export function plainVersion(text) {
  if (typeof text !== 'string') return undefined
  const parsed = parseVersion(text.replace(/^v/u, '').trim())
  if (parsed === undefined) return undefined
  const prerelease = parsed.prerelease.length === 0 ? '' : `-${parsed.prerelease.join('.')}`
  return `${parsed.major}.${parsed.minor}.${parsed.patch}${prerelease}`
}

/**
 * Normalize an update-API base URL to the origin plus an optional `/api` prefix.
 *
 * The contract serves the same routes at `<root>/v1/...` and `<root>/api/v1/...`,
 * and a configured root may already carry `/v1`. All four spellings collapse to
 * one form so the callers below can append their path unconditionally.
 * @param {string} raw - site root, root with `/v1`, or either with `/api`.
 * @returns {string | undefined} the normalized base, or `undefined` when unusable.
 */
export function normalizeUpdateBase(raw) {
  if (typeof raw !== 'string') return undefined
  const text = raw.trim()
  if (text.length === 0) return undefined
  let parsed
  try {
    parsed = new URL(text)
  } catch {
    return undefined
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return undefined
  // Credentials, query, and fragment have no meaning on an update endpoint, and
  // a base carrying them is a configuration mistake rather than a variant.
  if (parsed.username.length > 0 || parsed.password.length > 0 || parsed.search.length > 0 || parsed.hash.length > 0) {
    return undefined
  }
  const path = parsed.pathname.replace(/\/+$/u, '')
  let prefix
  if (path === '' || path === '/v1') prefix = ''
  else if (path === '/api' || path === '/api/v1') prefix = '/api'
  else return undefined
  return `${parsed.origin}${prefix}`
}

/**
 * Build the version query endpoint from a base URL.
 * @param {string} base - base URL, normalized first.
 * @returns {string | undefined} the `/v1/softupdates` URL, or `undefined` when the base is unusable.
 */
export function softUpdatesURL(base) {
  const normalized = normalizeUpdateBase(base)
  return normalized === undefined ? undefined : `${normalized}/v1/softupdates`
}

/**
 * Build the event reporting endpoint from a base URL.
 * @param {string} base - base URL, normalized first.
 * @returns {string | undefined} the `/v1/software/events` URL, or `undefined` when the base is unusable.
 */
export function softwareEventsURL(base) {
  const normalized = normalizeUpdateBase(base)
  return normalized === undefined ? undefined : `${normalized}/v1/software/events`
}

/**
 * The `platform` token the contract asks for (`windows-x64`, `macos-arm64`, …).
 *
 * Statistics only, never a branch: an unknown OS reports nothing rather than a
 * guess, because a wrong platform in the backend is worse than an absent one.
 * @param {object} [source] - `navigator`-shaped object, injectable for tests.
 * @returns {string | undefined} the identifier, or `undefined` when the OS is unknown.
 */
export function platformTag(source) {
  const nav = source ?? (typeof navigator === 'undefined' ? undefined : navigator)
  if (nav === undefined || nav === null) return undefined
  const hints = nav.userAgentData
  const hintPlatform = typeof hints?.platform === 'string' ? hints.platform : ''
  const userAgent = typeof nav.userAgent === 'string' ? nav.userAgent : ''
  let os
  if (/windows/iu.test(hintPlatform) || /windows/iu.test(userAgent)) os = 'windows'
  else if (/macos|macintosh|mac os x/iu.test(`${hintPlatform} ${userAgent}`)) os = 'macos'
  else if (/linux|android/iu.test(`${hintPlatform} ${userAgent}`)) os = 'linux'
  if (os === undefined) return undefined
  // Only Blink exposes an architecture hint; everywhere else the common 64-bit
  // build is the honest default for a desktop app.
  const arch = typeof hints?.architecture === 'string' && hints.architecture.length > 0
    ? hints.architecture
    : os === 'macos' ? 'arm64' : 'x64'
  return `${os}-${arch}`
}

/**
 * Read (or mint) the stable installation id the install event is de-duplicated by.
 * @param {Storage | undefined} storage - storage that may be absent.
 * @returns {string} a persistent id, or a fresh one when nothing can be stored.
 */
export function installIdentity(storage) {
  const stored = readStored(storage, 'installId')
  if (typeof stored === 'string' && stored.length > 0) return stored
  let minted
  try {
    minted = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
      ? crypto.randomUUID()
      : `mojie-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  } catch {
    minted = `mojie-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`
  }
  writeStored(storage, 'installId', minted)
  return minted
}

/** Narrow a decoded JSON value to an object. */
function isRecord(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

/** Read one optional text field, trimming it and collapsing blanks to absent. */
function readText(value) {
  if (typeof value !== 'string') return undefined
  const text = value.trim()
  return text.length === 0 ? undefined : text
}

/**
 * Pick the entry this plugin should be compared against.
 *
 * The response holds one entry per published `type`; the npm package is the one
 * a plugin manager can install, so it wins a tie, and the highest version wins
 * otherwise.
 * @param {object[]} entries - the decoded `updates` array.
 * @param {string} software - software code to match.
 * @returns {object | undefined} the normalized entry, or `undefined` when none is usable.
 */
function pickUpdate(entries, software) {
  const matched = entries.filter((entry) => entry.code === software)
  // An answer that names one software without a code is still about it; an
  // answer naming several is only trusted through an exact code match.
  const pool = matched.length > 0 ? matched : entries.length === 1 && entries[0].code === undefined ? entries : []
  let best
  for (const entry of pool) {
    const latestVersion = plainVersion(readText(entry.latestVersion) ?? '')
    if (latestVersion === undefined) continue
    const candidate = {
      latestVersion,
      forceUpdate: entry.forceUpdate === true,
      type: readText(entry.type),
      platform: readText(entry.platform),
      downloadUrl: readText(entry.downloadUrl),
      packageName: readText(entry.packageName),
      installCommand: readText(entry.installCommand),
      releaseNotes: readText(entry.releaseNotes),
      publishedAt: readText(entry.publishedAt),
    }
    if (best === undefined) {
      best = candidate
      continue
    }
    const order = compareVersions(candidate.latestVersion, best.latestVersion)
    if (order !== undefined && order > 0) best = candidate
    else if (order === 0 && candidate.type === 'npm' && best.type !== 'npm') best = candidate
  }
  return best
}

/**
 * Ask the platform which version it publishes for this plugin.
 *
 * `answered` separates the two outcomes a caller must not conflate: a failed
 * read is unknown and may be retried elsewhere, while an answer listing nothing
 * for this software is authoritative — the platform is the source of truth for
 * updates, so such an answer must not be second-guessed by a registry.
 *
 * The contract's facts are all optional here: a local `version` is sent only
 * when it is installed and spelled the way the platform parses it, and `userId`
 * only when a platform account is actually signed in, because the platform
 * infers the behaviour it counts from exactly that.
 * @param {object} [options] - endpoint, facts, and transport overrides.
 * @returns {Promise<{answered: boolean, update?: object}>} whether the platform answered, and the release when it named one.
 */
export async function fetchPlatformUpdate(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const software = options.software ?? SOFTWARE_CODE
  const url = softUpdatesURL(options.baseURL ?? UPDATE_BASE_URL)
  if (url === undefined || typeof fetchImpl !== 'function') return { answered: false }
  const query = new URLSearchParams({ software })
  const version = plainVersion(options.version ?? '')
  if (version !== undefined) query.set('version', version)
  const userId = readText(options.userId)
  if (userId !== undefined) query.set('userId', userId)
  const platform = readText(options.platform)
  if (platform !== undefined) query.set('platform', platform)

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  const forwardAbort = () => { controller.abort() }
  options.signal?.addEventListener?.('abort', forwardAbort, { once: true })
  if (options.signal?.aborted === true) controller.abort()
  try {
    const response = await fetchImpl(`${url}?${query.toString()}`, {
      method: 'GET',
      headers: { accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
      // The update API is public: the answer must not depend on the page's
      // cookies, and the site's `*` CORS header forbids sending them anyway.
      credentials: 'omit',
    })
    if (response?.ok !== true) return { answered: false }
    const body = await response.json()
    if (!isRecord(body)) return { answered: false }
    const list = Array.isArray(body.updates)
      ? body.updates
      : isRecord(body.data) && Array.isArray(body.data.updates) ? body.data.updates : undefined
    // A document without an updates list is not this API's answer at all.
    if (list === undefined) return { answered: false }
    const update = pickUpdate(list.filter(isRecord), software)
    return update === undefined ? { answered: true } : { answered: true, update }
  } catch {
    return { answered: false }
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener?.('abort', forwardAbort)
  }
}

/**
 * Report one objective fact to the platform.
 *
 * Fire-and-forget by contract: a failed report is never an error in the
 * plugin's own flow, so every failure — including an unusable base URL — only
 * answers `false`.
 * @param {object} options - event code, the facts that event carries, and transport overrides.
 * @returns {Promise<boolean>} whether the platform accepted the report.
 */
export async function reportSoftwareEvent(options = {}) {
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const url = softwareEventsURL(options.baseURL ?? UPDATE_BASE_URL)
  const code = options.event
  if (url === undefined || typeof fetchImpl !== 'function') return false
  if (code !== EVENT.install && code !== EVENT.login && code !== EVENT.download) return false
  const payload = { software: options.software ?? SOFTWARE_CODE, event: code }
  const userId = readText(options.userId)
  // `event: 2` is the one event the contract requires a user for: without an
  // account it would count a login that did not happen.
  if (code === EVENT.login && userId === undefined) return false
  if (userId !== undefined) payload.userId = userId
  const version = plainVersion(options.version ?? '')
  if (version !== undefined) payload.version = version
  const platform = readText(options.platform)
  if (platform !== undefined) payload.platform = platform
  const installId = readText(options.installId)
  if (installId !== undefined) payload.installId = installId

  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  const forwardAbort = () => { controller.abort() }
  options.signal?.addEventListener?.('abort', forwardAbort, { once: true })
  if (options.signal?.aborted === true) controller.abort()
  try {
    const response = await fetchImpl(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json' },
      body: JSON.stringify(payload),
      signal: controller.signal,
      credentials: 'omit',
      cache: 'no-store',
      // `keepalive` lets a report survive the navigation an update starts.
      keepalive: true,
    })
    // The event route answers 201, so success is any 2xx — never just 200.
    // A path the site does not serve yet still answers 2xx: it hands back the
    // web app's HTML page instead of the JSON the contract promises, so a plain
    // `ok` would claim an event was counted when nothing was. The content type
    // separates the two without depending on the body.
    if (response?.ok !== true) return false
    const contentType = response.headers?.get?.('content-type')
    if (typeof contentType === 'string' && contentType.length > 0 && !/json/iu.test(contentType)) return false
    return true
  } catch {
    return false
  } finally {
    clearTimeout(timer)
    options.signal?.removeEventListener?.('abort', forwardAbort)
  }
}

/**
 * Read one registry's `latest` dist-tag.
 *
 * Only used when the platform answers nothing; see {@link REGISTRIES}.
 * @param {string} registry - registry base URL without a trailing slash.
 * @param {object} settings - fetch implementation, package name, timeout, and caller signal.
 * @returns {Promise<{version: string, registry: string} | undefined>} the answer, or `undefined` on any failure.
 */
async function readRegistryLatest(registry, settings) {
  const { fetchImpl, packageName, timeoutMs, signal } = settings
  const controller = new AbortController()
  const timer = setTimeout(() => { controller.abort() }, timeoutMs)
  const forwardAbort = () => { controller.abort() }
  signal?.addEventListener?.('abort', forwardAbort, { once: true })
  if (signal?.aborted === true) controller.abort()
  try {
    // A scoped name keeps its `/` encoded: both registries accept `%2F` and
    // serve the version document for the tag.
    const url = `${registry.replace(/\/+$/u, '')}/${encodeURIComponent(packageName)}/latest`
    const response = await fetchImpl(url, {
      headers: { accept: 'application/json' },
      signal: controller.signal,
      cache: 'no-store',
    })
    if (response?.ok !== true) return undefined
    const body = await response.json()
    if (typeof body?.version !== 'string' || parseVersion(body.version) === undefined) return undefined
    // A deprecated tag still installs, but it is not worth a reminder.
    if (typeof body.deprecated === 'string' && body.deprecated.length > 0) return undefined
    return { version: body.version, registry }
  } catch {
    return undefined
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener?.('abort', forwardAbort)
  }
}

/**
 * Ask every registry in parallel and keep the newest answer.
 *
 * The two public registries can lag each other, so a single answer is not
 * enough: the highest valid version any of them publishes is the one users can
 * install.
 * @param {object} [options] - overrides for tests and embedders.
 * @returns {Promise<{version: string, registry: string} | undefined>} the newest published version.
 */
export async function fetchLatestVersion(options = {}) {
  const settings = {
    fetchImpl: options.fetchImpl ?? globalThis.fetch,
    packageName: options.packageName ?? PACKAGE_NAME,
    timeoutMs: options.timeoutMs ?? DEFAULT_TIMEOUT_MS,
    signal: options.signal,
  }
  if (typeof settings.fetchImpl !== 'function') return undefined
  const registries = options.registries ?? REGISTRIES
  const answers = await Promise.all(registries.map((registry) => readRegistryLatest(registry, settings)))
  let best
  for (const answer of answers) {
    if (answer === undefined) continue
    if (best === undefined || isNewerVersion(answer.version, best.version)) best = answer
  }
  return best
}

/**
 * Resolve the storage the reminder remembers its state in.
 * @param {Storage | null | undefined} storage - explicit storage, or `undefined` to use `localStorage`.
 * @returns {Storage | undefined} the storage, or `undefined` where the page has none.
 */
function resolveStorage(storage) {
  if (storage !== undefined) return storage ?? undefined
  try {
    return typeof localStorage === 'undefined' ? undefined : localStorage
  } catch {
    // Privacy modes can throw on access.
    return undefined
  }
}

/**
 * Read one stored field.
 * @param {Storage | undefined} storage - storage that may be absent.
 * @param {string} key - field name without the prefix.
 * @returns {any} the parsed value, or `undefined`.
 */
function readStored(storage, key) {
  if (storage === undefined) return undefined
  try {
    const raw = storage.getItem(STORAGE_PREFIX + key)
    return raw === null || raw === undefined ? undefined : JSON.parse(raw)
  } catch {
    return undefined
  }
}

/**
 * Write one stored field, ignoring a full or unavailable storage.
 * @param {Storage | undefined} storage - storage that may be absent.
 * @param {string} key - field name without the prefix.
 * @param {any} value - JSON-serializable value.
 * @returns {void}
 */
function writeStored(storage, key, value) {
  if (storage === undefined) return
  try {
    storage.setItem(STORAGE_PREFIX + key, JSON.stringify(value))
  } catch {
    // Remembering the reminder is not worth failing a page over.
  }
}

/**
 * Remove one stored field, ignoring a full or unavailable storage.
 * @param {Storage | undefined} storage - storage that may be absent.
 * @param {string} key - field name without the prefix.
 * @returns {void}
 */
function removeStored(storage, key) {
  if (storage === undefined) return
  try {
    storage.removeItem(STORAGE_PREFIX + key)
  } catch {
    // Forgetting is as unimportant as remembering.
  }
}

/**
 * Create the reminder state one page shares between its toast and the Models card.
 *
 * The snapshot is `{ phase, current, latest, available, forceUpdate, checkedAt,
 * failedAt, source, installCommand, downloadUrl }`. `available` means a newer
 * release exists.
 *
 * A published update is not something a user can switch off: there is no
 * dismissal, no snooze, and no stored "already told them" flag, so every launch
 * keeps saying that a newer release exists until it is installed. The reminder is
 * a non-blocking card, which is what makes that bearable.
 *
 * Three event reporters sit beside it. They never throw and never block:
 * {@link createUpdateStore#notifyInstalled} and
 * {@link createUpdateStore#notifyLogin} run once per launch, and
 * {@link createUpdateStore#notifyDownloadStarted} runs when a user takes the
 * update.
 * @param {object} [options] - overrides for tests and embedders.
 * @returns {object} the store: `getSnapshot`, `subscribe`, `check`, `start`, `dispose`, and the event reporters.
 */
export function createUpdateStore(options = {}) {
  const current = options.current ?? pluginVersion
  const storage = resolveStorage(options.storage)
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const baseURL = options.baseURL ?? UPDATE_BASE_URL
  const software = options.software ?? SOFTWARE_CODE
  const packageName = options.packageName ?? PACKAGE_NAME
  // Falling back to npm keeps reminders working on a deployment that has not
  // shipped the update endpoint; `[]` turns it off entirely.
  const fallbackRegistries = options.fallbackRegistries ?? options.registries ?? REGISTRIES
  const reportEvents = options.reportEvents ?? true
  const platform = options.platform ?? platformTag()
  const resolveUserId = options.resolveUserId
  const now = options.now ?? (() => Date.now())
  const checkIntervalMs = options.checkIntervalMs ?? DEFAULT_CHECK_INTERVAL_MS
  const retryIntervalMs = options.retryIntervalMs ?? DEFAULT_RETRY_INTERVAL_MS
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS
  const firstDelayMs = options.firstDelayMs ?? DEFAULT_FIRST_DELAY_MS
  // The account read is a same-origin call, so it is expected to answer at once;
  // the limit only exists so a stuck one cannot hold the update check hostage.
  const userIdTimeoutMs = options.userIdTimeoutMs ?? DEFAULT_USER_ID_TIMEOUT_MS
  const userIdWaitMs = options.userIdWaitMs ?? DEFAULT_USER_ID_WAIT_MS

  const storedLatest = readStored(storage, 'latest')
  const storedCheckedAt = Number(readStored(storage, 'checkedAt')) || 0
  const storedFailedAt = Number(readStored(storage, 'failedAt')) || 0
  // A build that still honored a dismissal leaves the key behind; it is dead
  // weight now, and clearing it keeps one source of truth on this machine.
  removeStored(storage, 'dismissed')

  let state = {
    current,
    latest: typeof storedLatest === 'string' ? storedLatest : undefined,
    available: typeof storedLatest === 'string' && isNewerVersion(storedLatest, current),
    phase: 'idle',
    checkedAt: storedCheckedAt,
    failedAt: storedFailedAt,
    forceUpdate: false,
    source: undefined,
    installCommand: undefined,
    downloadUrl: undefined,
    userId: undefined,
  }
  /** @type {Set<() => void>} */
  const listeners = new Set()
  let controller
  let timer
  let disposed = false
  // One account read per page: the update check, the login report, and the
  // download report all want the same `userId`, and none of them may prompt for
  // a credential just to fill a statistics field.
  let memoUserId

  /** Publish one snapshot change to every subscriber. */
  const publish = (patch) => {
    state = { ...state, ...patch }
    for (const listener of [...listeners]) listener()
  }

  /** Whether the last attempt is old enough to repeat. */
  const shouldCheck = () => {
    const stamp = Math.max(state.checkedAt, state.failedAt)
    if (stamp === 0) return true
    // A cached answer is about the build that asked for it. After the plugin is
    // updated (or rolled back) that answer says nothing about this build, so it
    // must not be allowed to hide a release for the rest of the interval.
    if (readStored(storage, 'checkedVersion') !== current) return true
    const wait = state.failedAt > state.checkedAt ? retryIntervalMs : checkIntervalMs
    return now() - stamp >= wait
  }

  /**
   * The signed-in platform account id, when there is one.
   *
   * Absent covers both "no account" and "cannot tell": the contract's unlogged
   * flow is a request without `userId`, so a failure here is a fact, not an
   * error. The read is bounded too — an account route that hangs must never keep
   * the update check from running.
   * @returns {Promise<string | undefined>} the id, or `undefined`.
   */
  const readUserId = async () => {
    if (memoUserId !== undefined) return memoUserId
    if (typeof resolveUserId !== 'function') return undefined
    const limit = new AbortController()
    const timer = setTimeout(() => { limit.abort() }, userIdTimeoutMs)
    try {
      const value = readText(await resolveUserId(limit.signal))
      if (value !== undefined) memoUserId = value
      return value
    } catch {
      return undefined
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * The account id, or `undefined` when it does not arrive quickly.
   *
   * A slow account read only loses the statistics attribution for this one
   * request; the read keeps running and a later check can still use it.
   * @returns {Promise<string | undefined>} the id when it is ready in time.
   */
  const waitForUserId = async () => {
    if (memoUserId !== undefined) return memoUserId
    let timer
    const deadline = new Promise((resolve) => {
      timer = setTimeout(() => { resolve(undefined) }, userIdWaitMs)
    })
    try {
      return await Promise.race([readUserId(), deadline])
    } finally {
      clearTimeout(timer)
    }
  }

  /** Report the install fact once per installed version. */
  const notifyInstalled = async () => {
    if (!reportEvents) return false
    if (readStored(storage, 'seenVersion') === current) return false
    const accepted = await reportSoftwareEvent({
      baseURL,
      software,
      event: EVENT.install,
      version: current,
      platform,
      installId: installIdentity(storage),
      fetchImpl,
      timeoutMs,
    })
    // Only a counted report is remembered, so a failed one is retried on the
    // next launch instead of being silently dropped.
    if (accepted) writeStored(storage, 'seenVersion', current)
    return accepted
  }

  /** Report the login fact once per account per installation. */
  const notifyLogin = async (userId) => {
    if (!reportEvents) return false
    const id = readText(userId ?? state.userId)
    if (id === undefined) return false
    if (readStored(storage, 'loginUserId') === id) return false
    const accepted = await reportSoftwareEvent({
      baseURL,
      software,
      event: EVENT.login,
      userId: id,
      platform,
      installId: installIdentity(storage),
      fetchImpl,
      timeoutMs,
    })
    if (accepted) writeStored(storage, 'loginUserId', id)
    return accepted
  }

  /** Report the download fact once per release the user decided to take. */
  const notifyDownloadStarted = async () => {
    if (!reportEvents) return false
    if (state.latest === undefined) return false
    if (readStored(storage, 'downloadVersion') === state.latest) return false
    const accepted = await reportSoftwareEvent({
      baseURL,
      software,
      event: EVENT.download,
      // The contract asks for the *local* version here: it is the download a
      // user started from this build, not the release they are moving to.
      version: current,
      userId: state.userId,
      platform,
      installId: installIdentity(storage),
      fetchImpl,
      timeoutMs,
    })
    if (accepted) writeStored(storage, 'downloadVersion', state.latest)
    return accepted
  }

  const store = {
    /** Current reminder state. */
    getSnapshot: () => state,

    /**
     * Observe state changes.
     * @param {() => void} listener - called after each change.
     * @returns {() => void} unsubscribe.
     */
    subscribe(listener) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },

    /**
     * Read the update API once unless a recent answer says otherwise.
     * @param {{force?: boolean}} [options] - `force` asks even when a cached answer is fresh.
     * @returns {Promise<object>} the resulting snapshot.
     */
    async check({ force = false } = {}) {
      if (disposed || state.phase === 'checking') return state
      if (!force && !shouldCheck()) return state
      publish({ phase: 'checking' })
      const inner = new AbortController()
      controller = inner
      const userId = await readUserId()
      if (disposed || controller !== inner) return state
      let answer
      let source
      let answeredByPlatform = false
      const asked = await fetchPlatformUpdate({
        baseURL,
        software,
        version: current,
        userId,
        platform,
        fetchImpl,
        timeoutMs,
        signal: inner.signal,
      })
      if (asked.answered) {
        answeredByPlatform = true
        // `update` is absent when the platform answered with nothing for this
        // software: that is an answer of its own, handled below.
        if (asked.update !== undefined) {
          answer = asked.update
          source = 'platform'
        }
      } else if (fallbackRegistries.length > 0) {
        // Only a failed platform read falls back: a platform answer of "nothing
        // newer" is authoritative and must not be second-guessed by npm.
        const registry = await fetchLatestVersion({
          fetchImpl,
          registries: fallbackRegistries,
          packageName,
          timeoutMs,
          signal: inner.signal,
        })
        if (registry !== undefined) {
          answer = { latestVersion: registry.version, forceUpdate: false, registry: registry.registry }
          source = 'registry'
        }
      }
      if (disposed || controller !== inner) return state
      controller = undefined
      const stamp = now()
      if (answeredByPlatform && answer === undefined) {
        // A cached reminder must not outlive the answer that cleared it.
        removeStored(storage, 'latest')
        writeStored(storage, 'checkedAt', stamp)
        writeStored(storage, 'checkedVersion', current)
        publish({
          phase: 'done',
          latest: undefined,
          available: false,
          checkedAt: stamp,
          forceUpdate: false,
          source: 'platform',
          installCommand: undefined,
          downloadUrl: undefined,
          userId,
        })
        return state
      }
      if (answer === undefined) {
        writeStored(storage, 'failedAt', stamp)
        publish({ phase: 'failed', failedAt: stamp })
        return state
      }
      writeStored(storage, 'latest', answer.latestVersion)
      writeStored(storage, 'checkedAt', stamp)
      // Remember which build this answer is about; see `shouldCheck`.
      writeStored(storage, 'checkedVersion', current)
      publish({
        phase: 'done',
        latest: answer.latestVersion,
        checkedAt: stamp,
        available: isNewerVersion(answer.latestVersion, current),
        forceUpdate: answer.forceUpdate === true,
        source,
        installCommand: answer.installCommand,
        downloadUrl: answer.downloadUrl,
        userId,
      })
      return state
    },

    /**
     * Schedule the page-load reports and the update check.
     *
     * Only the *check* is throttled; the install fact is about this launch, so a
     * page that already checked an hour ago still reports it. Nothing awaits the
     * reports: a slow event route must not delay the reminder.
     * @param {{delayMs?: number, force?: boolean}} [options] - delay override (mainly for tests), and whether this launch must ask regardless of a cached answer.
     * @returns {() => void} cancels the timer and any running request.
     */
    start({ delayMs = firstDelayMs, force = false } = {}) {
      if (disposed || timer !== undefined) return () => {}
      timer = setTimeout(() => {
        timer = undefined
        // Both reports are about this launch, not about a check that may be
        // skipped as recently answered, and neither may delay the reminder.
        void notifyInstalled()
        void readUserId().then((userId) => {
          if (userId !== undefined && !disposed) void notifyLogin(userId)
        })
        void store.check({ force })
      }, delayMs)
      return () => { store.dispose() }
    },

    /** @see notifyInstalled */
    notifyInstalled,

    /** @see notifyLogin */
    notifyLogin,

    /** @see notifyDownloadStarted */
    notifyDownloadStarted,

    /**
     * Release timers, listeners, and an in-flight request.
     * @returns {void}
     */
    dispose() {
      disposed = true
      if (timer !== undefined) {
        clearTimeout(timer)
        timer = undefined
      }
      controller?.abort()
      controller = undefined
      listeners.clear()
    },
  }
  return store
}
