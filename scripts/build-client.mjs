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
 * `MOJIE_UPDATE_BASE` is compiled in as `__MOJIE_UPDATE_BASE__` so a build can
 * point the update endpoints at another deployment without touching source — a
 * development build against the test site, for instance. Leaving it unset keeps
 * the module's own default, which is the platform site.
 */

import { readFileSync } from 'node:fs'
import { build } from 'esbuild'

const ID = '@mojieai/dsh-mojie-model-provider'
const manifest = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8'))
const updateBase = (process.env.MOJIE_UPDATE_BASE ?? '').trim()
// Said out loud because this decides where every user's copy of the plugin asks
// about updates: the platform site unless the build overrides it.
console.log(
  '[build-client] update endpoints: '
  + (updateBase === '' ? 'the platform site (MOJIE_UPDATE_BASE not set)' : updateBase),
)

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
