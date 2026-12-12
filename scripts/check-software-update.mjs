#!/usr/bin/env node
/**
 * Exercise the platform's software-update API the way the plugin does.
 *
 * This is a development check, not part of the build: it calls the same
 * functions the browser half uses (`fetchPlatformUpdate`, `reportSoftwareEvent`)
 * so the endpoint derivation, the response mapping, and the event payloads can
 * be verified against a real deployment before a bundle is shipped.
 *
 * Usage:
 *   node scripts/check-software-update.mjs [baseURL] [installedVersion]
 *
 * `baseURL` defaults to the bundled base (the test deployment). `installedVersion`
 * defaults to this package's version; pass an older one to see the
 * "an update is available" branch, which a local checkout ahead of the registry
 * cannot otherwise reach.
 *
 * Environment:
 *   MOJIE_USER_ID  report as a signed-in account (fetched from /v1/management
 *                  when omitted, if MOJIE_API_KEY is also set)
 *   MOJIE_API_KEY  read the account id once, for the signed-in flows
 */

import { readFileSync } from 'node:fs'
import {
  DEFAULT_UPDATE_BASE_URL,
  SOFTWARE_CODE,
  compareVersions,
  fetchPlatformUpdate,
  isNewerVersion,
  plainVersion,
  platformTag,
  reportSoftwareEvent,
  softUpdatesURL,
  softwareEventsURL,
} from '../src/client/update-check.js'

const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const base = process.argv[2] ?? DEFAULT_UPDATE_BASE_URL
const installed = plainVersion(process.argv[3] ?? manifest.version)
const failures = []

/** Print one labelled block. */
function section(title) {
  console.log(`\n=== ${title} ===`)
}

/** Record and print one assertion. */
function check(label, ok, detail = '') {
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${label}${detail === '' ? '' : `  ${detail}`}`)
  if (!ok) failures.push(label)
}

/** Read the signed-in account id, when one is configured. */
async function accountId() {
  if (typeof process.env.MOJIE_USER_ID === 'string' && process.env.MOJIE_USER_ID.length > 0) {
    return process.env.MOJIE_USER_ID
  }
  const key = process.env.MOJIE_API_KEY
  if (typeof key !== 'string' || key.length === 0) return undefined
  try {
    const response = await fetch(new URL('/v1/management', base), {
      headers: { 'x-api-key': key, accept: 'application/json' },
    })
    if (!response.ok) return undefined
    const body = await response.json()
    return typeof body?.userId === 'string' ? body.userId : undefined
  } catch {
    return undefined
  }
}

section('endpoints')
console.log(`software   ${SOFTWARE_CODE}`)
console.log(`installed  ${installed ?? '(unparsable)'}`)
console.log(`updates    ${softUpdatesURL(base)}`)
console.log(`events     ${softwareEventsURL(base)}`)
check('base URL derives both endpoints', softUpdatesURL(base) !== undefined && softwareEventsURL(base) !== undefined)

section('query the published version')
const asked = await fetchPlatformUpdate({ baseURL: base, version: installed, platform: platformTag() })
check('the endpoint answered', asked.answered === true)
if (asked.update !== undefined) {
  console.log(`latest     ${asked.update.latestVersion}  (type ${asked.update.type ?? '?'}, force ${asked.update.forceUpdate})`)
  if (asked.update.installCommand !== undefined) console.log(`install    ${asked.update.installCommand}`)
  const order = compareVersions(asked.update.latestVersion, installed)
  console.log(`decision   ${isNewerVersion(asked.update.latestVersion, installed) ? 'update available' : 'up to date'}`)
  check('the advertised version can be compared with the installed one', order !== undefined)
} else if (asked.answered) {
  console.log('decision   the platform publishes no entry for this software')
}

section('an older installation sees the update')
const older = '0.0.1'
const asOlder = await fetchPlatformUpdate({ baseURL: base, version: older, platform: platformTag() })
if (asOlder.update !== undefined) {
  check(`a v${older} install is told to update`, isNewerVersion(asOlder.update.latestVersion, older), `latest ${asOlder.update.latestVersion}`)
} else {
  console.log(`SKIP  the platform publishes no entry to compare against v${older}`)
}

section('signed-in request')
const userId = await accountId()
if (userId === undefined) {
  console.log('SKIP  set MOJIE_USER_ID (or MOJIE_API_KEY) to exercise the signed-in flow')
} else {
  const signedIn = await fetchPlatformUpdate({ baseURL: base, version: installed, userId, platform: platformTag() })
  check('a signed-in query is answered too', signedIn.answered === true, `userId ${userId}`)
}

section('event reports')
const download = await reportSoftwareEvent({
  baseURL: base,
  event: 3,
  version: installed,
  userId,
  platform: platformTag(),
})
check('a download event is accepted (2xx, per the contract 201)', download)

const install = await reportSoftwareEvent({
  baseURL: base,
  event: 1,
  version: installed,
  platform: platformTag(),
  installId: `check-script-${installed}`,
})
check('an install event is accepted', install)

const login = await reportSoftwareEvent({ baseURL: base, event: 2, userId })
if (userId === undefined) {
  check('a login event without an account is refused locally', login === false)
} else {
  check('a login event with an account is accepted', login)
}

console.log(`\n${failures.length === 0 ? 'ALL CHECKS PASSED' : `${failures.length} CHECK(S) FAILED`}`)
process.exitCode = failures.length === 0 ? 0 : 1
