/**
 * Bundle the browser half into the DSH client-module factory format.
 *
 * The official client packages build through the monorepo's tsdown preset. This
 * standalone repository only needs one dependency (`react`), so esbuild plus the
 * documented `window.__ModuleLoader__.load({...})` wrapper is enough.
 *
 * The package version is compiled in as `__MOJIE_VERSION__` so the update
 * reminder compares against the version this bundle was built from, without
 * reading `package.json` from the page.
 *
 * `MOJIE_UPDATE_BASE` is compiled in as `__MOJIE_UPDATE_BASE__` so the update
 * endpoints can be pointed at another deployment without touching source: set
 * it to the main site once that site serves `/v1/softupdates`. Leaving it unset
 * keeps the module's own default, which is the test deployment.
 */

import { readFileSync } from 'node:fs'
import { build } from 'esbuild'

const ID = '@mojieai/dsh-mojie-model-provider'
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const updateBase = (process.env.MOJIE_UPDATE_BASE ?? '').trim()
if (updateBase === '') {
  // Not fatal: the module's own default answers, and the npm registry still
  // backs it up. Said out loud anyway, because a release build that quietly
  // points at a test site is exactly the mistake this flag exists to prevent.
  console.warn(
    '[build-client] MOJIE_UPDATE_BASE is not set: the update check will target the test deployment. '
    + 'Set it (for example https://www.mojieaigc.com) for a release build.',
  )
}

await build({
  entryPoints: ['src/client/index.js'],
  outfile: 'lib/client.js',
  bundle: true,
  format: 'cjs',
  platform: 'browser',
  target: 'es2022',
  external: ['react'],
  define: {
    __MOJIE_VERSION__: JSON.stringify(manifest.version),
    __MOJIE_UPDATE_BASE__: JSON.stringify(updateBase),
  },
  banner: {
    js: `window.__ModuleLoader__.load({\n`
      + `  id: ${JSON.stringify(ID)},\n`
      + '  factory: (require) => {\n'
      + '    var module = { exports: {} };\n'
      + '    var exports = module.exports;',
  },
  footer: {
    js: '    return module.exports;\n  }\n});\n',
  },
  logLevel: 'info',
})
