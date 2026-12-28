/**
 * Mojie model-provider plugin for DeepSeek Harness.
 * @module @mojieai/dsh-mojie-model-provider
 */

import type { Context } from '@deepseek-ai/cordis'
import type { LlmAdapter } from '@deepseek-ai/dsh-llm'
import { LlmError, resolveImageAttachmentAccess } from '@deepseek-ai/dsh-llm'
import { MojieAdapter } from './adapter.js'
import { registerAccountRoute } from './account-route.js'
import { registerWindowsPathGuidance } from './windows-path-guidance.js'
import { assertUsableApiKey } from './core/credential.js'
import { MojieManagementClient, type MojieAccount } from './core/management.js'
import { registerAccountCommand } from './commands/account.js'
import { registerImageCommand } from './commands/image.js'
import {
  Config, normalizeConfig, plainOptions, resolveConfig, type Config as PluginConfig, type ResolvedConfig,
} from './config.js'
import { discoverDraftModels } from './discovery.js'
import { MEDIA_MODELS_DISCOVERY_API, MojieMediaClient } from './media/client.js'
import { MojieService } from './service.js'
import { registerAccountTools } from './tools/account.js'
import { registerImageTools } from './tools/image.js'

/** Settings namespace shared by the provider directory, discovery, and the Models page card. */
export const SETTINGS_NS = 'mojie'

export { Config, normalizeConfig }
export type { Config as PluginConfig, MojieModelConfig } from './config.js'

/**
 * Public API for other plugins — chat side.
 *
 * `ctx.mojie` is the configured route (this plugin's key, baseURL, and clocks);
 * `MojieClient` is the same capability without the plugin, for a caller that
 * brings its own endpoint and credential. `builtinModel` and `fetchModelListing`
 * expose the shipped catalog and the raw discovery call.
 */
export { MojieClient } from './core/client.js'
export { mojieAuthHeaders } from './core/auth.js'
export type { MojieAuthOptions } from './core/auth.js'
export type {
  MojieChatMessage, MojieChatRequest, MojieChatResult, MojieClientOptions, MojieContent,
} from './core/client.js'
/**
 * Account surface for other plugins and scripts.
 *
 * `MojieManagementClient` is the framework-free `GET /v1/management` reader;
 * `MojieService.account()` is the same read bound to the running provider
 * configuration. `managementURL` builds the endpoint for a bare fetch.
 */
export { DEFAULT_MANAGEMENT_TIMEOUT_MS, MojieManagementClient } from './core/management.js'
export type { MojieAccount, MojieManagementClientOptions } from './core/management.js'
export { managementURL } from './core/endpoint.js'
export { MOJIE_SERVICE, MojieService } from './service.js'
export type { MojieChatTextOptions, MojieServiceOptions } from './service.js'
export { builtinModel } from './catalog.js'
export type { MojieCatalogModel, ResolveModelOptions } from './catalog.js'
export { fetchModelListing } from './discovery.js'
export type { MojieDiscoveredModel } from './discovery.js'
/**
 * Thinking vocabulary shared with other plugins.
 *
 * `publishedEffortIds` / `publishedDefaultEffort` turn a `/v1/models`
 * `reasoning` block into DSH effort ids, and `vendorReasoningProfile` answers
 * "which ladder should this id get" when the listing is silent.
 * `describeEfforts` labels a hand-written ladder, so an embedder publishes the
 * same levels the provider route does.
 */
export {
  defaultEffortFor,
  describeEfforts,
  publishedDefaultEffort,
  publishedEffortIds,
  vendorReasoningProfile,
} from './reasoning.js'
export type { ReasoningRung, VendorReasoningProfile } from './reasoning.js'

/**
 * Public API for other plugins — image side.
 *
 * `MojieMediaClient` is the `/v1/media` task client the native tools and
 * `/image` both use, so a caller can own a task (different key, background job,
 * tests) without the tool registry. The registrars exist for embedders that
 * mount the capability under their own services.
 */
export {
  MojieMediaClient, MEDIA_MODELS_DISCOVERY_API, isImageMediaModel, sniffImageMediaType,
} from './media/client.js'
export type {
  MojieMediaClientOptions, MojieMediaImage, MojieMediaModel, MojieMediaOutputModality, MojieMediaRequest,
  MojieMediaTask,
} from './media/client.js'
export { registerImageTools } from './tools/image.js'
export type { MojieImageToolOptions } from './tools/image.js'
export { IMAGE_COMMAND_NAME, registerImageCommand } from './commands/image.js'
export type { ImageCommandOptions } from './commands/image.js'
/**
 * Account tool and command for embedders that mount these capabilities under
 * their own services.
 */
export { registerAccountTools } from './tools/account.js'
export type { MojieAccountToolOptions } from './tools/account.js'
export { ACCOUNT_COMMAND_NAME, registerAccountCommand } from './commands/account.js'
export type { AccountCommandOptions } from './commands/account.js'
/**
 * Browser bridge: the same-origin route the Settings page reads through.
 * Embedders that mount their own client half can register it directly.
 */
export { ACCOUNT_ROUTE, registerAccountRoute } from './account-route.js'
export type { MojieAccountRouteOptions } from './account-route.js'
export { WINDOWS_PATH_GUIDANCE, WINDOWS_PATH_SECTION, registerWindowsPathGuidance } from './windows-path-guidance.js'
export { DEFAULT_IMAGE_MODEL, DEFAULT_IMAGE_MODEL_BLOCKLIST } from './config.js'

declare module '@deepseek-ai/cordis' {
  interface Context {
    /**
     * The Mojie client service, provided while this provider plugin is loaded.
     * Consumers declare `inject: ['mojie']` and call `ctx.mojie.chat(...)`,
     * `ctx.mojie.client()`, `ctx.mojie.chatText(...)`, `ctx.mojie.listModels()`,
     * or `ctx.mojie.account()`.
     */
    mojie: MojieService
  }
}

/** Display name used in diagnostics; optional metadata. */
export const name = 'dsh-mojie-model-provider'

/**
 * Services this plugin requires before it activates. `llm` provides
 * `ctx.llm.registerAdapter`, which is the only contribution this plugin makes.
 * Loading order is derived from these dependencies, not file order.
 */
export const inject = ['llm']

/**
 * Provider route ids this plugin claims. A provider route maps to exactly one adapter,
 * so registering a second adapter for the same route is an error the harness rejects.
 */
export const PROVIDER_ROUTES = ['mojie']

/**
 * Volatile settings that shape the provider's advertised model catalog or its
 * display metadata. A settings write updates these references in place, so the
 * adapter's model list changes without the plugin being remounted.
 */
const MODEL_CATALOG_CONFIG_FIELDS: ReadonlySet<string> = new Set([
  'apiKeyEnv',
  'baseURL',
  'models',
  'reasoningDefaults',
])

/** Credential seam owned by the host; the Models page writes keys through it. */
interface CredentialsService {
  resolve(ref: string): Promise<{ value: string } | undefined>
}

/**
 * Resolve one credential reference through the host credential seam, falling
 * back to the process environment for deployments that only export the key.
 * @param ctx - plugin context used to reach the optional credentials service.
 * @param ref - credential reference such as `MOJIE_API_KEY`.
 * @returns the trimmed, usable credential.
 * @throws {LlmError} `MISSING_CREDENTIAL` when nothing supplies the reference.
 */
export async function resolveCredential(ctx: Context, ref: string): Promise<string> {
  const credentials = ctx.get('credentials') as CredentialsService | undefined
  const stored = credentials === undefined ? undefined : (await credentials.resolve(ref))?.value
  const value = stored ?? process.env[ref]
  if (value === undefined || value.length === 0) {
    throw new LlmError(
      `mojie: no credential for "${ref}"; store it through the credentials service (the Models page writes it) or export it`,
      'MISSING_CREDENTIAL',
    )
  }
  return await assertUsableApiKey(value, 'mojie', ref)
}

/**
 * Log sink for repaired image budgets, bound to one plugin context.
 *
 * `resolveConfig` already swallows sink failures; this keeps the call sites
 * short and the logger access in one place.
 * @param ctx - plugin context owning the logger.
 * @returns a reporter for one repaired budget value.
 */
function budgetReporter(ctx: Context): (message: string) => void {
  return (message) => {
    ctx.logger.warn(message)
  }
}

/**
 * Build the Mojie adapter from validated plugin configuration.
 * @param config - parsed volatile plugin configuration.
 * @param ctx - plugin context used to resolve optional host services.
 * @returns the adapter serving the Mojie route.
 */
export function createAdapter(config: PluginConfig, ctx: Context): LlmAdapter {
  const readConfig = (): ResolvedConfig => resolveConfig(config, budgetReporter(ctx))
  return new MojieAdapter({
    config: readConfig,
    resolveApiKey: (ref) => resolveCredential(ctx, ref),
    resolveAttachments: () => ctx.get('attachments'),
    resolveImageAccess: (ref) => {
      const attachments = ctx.get('attachments')
      if (attachments === undefined) return undefined
      return resolveImageAttachmentAccess(
        attachments,
        (hostPath) => {
          const fs = ctx.get('fs') as { processPathFromHostPath(hostPath: string): string | undefined } | undefined
          return fs?.processPathFromHostPath(hostPath)
        },
        ref,
      )
    },
  })
}

/**
 * Plugin body: registers the Mojie provider route, the configurable-provider
 * directory entry, and the draft model discovery on `ctx.llm` as effects.
 * @param ctx - registrant context carrying the `llm` service declared in {@link inject}.
 * @param config - parsed volatile plugin configuration.
 */
export function apply(ctx: Context, config: PluginConfig): void {
  const initial = plainOptions(config)
  const readConfig = (): ResolvedConfig => resolveConfig(config, budgetReporter(ctx))
  // The blacklist is read through the live Config on every listing, so a
  // profile-patch edit (which HMR reloads) or a settings write applies without
  // remounting the plugin.
  const blockedImageModels = (): readonly string[] => readConfig().imageModelBlocklist
  // The settings namespace is the profile entry id. The bundle patch pins
  // `id: mojie`; a hand-written mount must do the same for the Models card and
  // settings writes to address the running entry.
  const entryId = (ctx.fiber as unknown as {
    entry?: { options?: { id?: string } }
  }).entry?.options?.id
  if (entryId !== undefined && entryId !== SETTINGS_NS) {
    ctx.logger.warn(
      `mojie: mount this provider with entry id "${SETTINGS_NS}" so the Models page can edit it`
      + ` (got "${entryId}")`,
    )
  }
  const adapter = createAdapter(config, ctx)
  // Other plugins reach this capability through `ctx.mojie` (inject: ['mojie']).
  // The service registers itself on this context, so its lifetime is this
  // plugin's fiber and it disappears when the plugin unloads.
  new MojieService(ctx, {
    config: readConfig,
    resolveApiKey: (ref) => resolveCredential(ctx, ref),
    provider: PROVIDER_ROUTES[0]!,
  })
  ctx.llm.registerConfigurableProviders([{
    provider: PROVIDER_ROUTES[0]!,
    displayName: 'Mojie',
    settingsNs: SETTINGS_NS,
    settingsPath: [],
    defaultBaseURL: initial.baseURL,
  }])
  ctx.llm.registerModelDiscovery(SETTINGS_NS, async (request, signal) => {
    const current = readConfig()
    const apiKey = request.apiKey ?? await resolveCredential(ctx, current.apiKeyEnv)
    // The Settings card reuses this one discovery surface for its image-model
    // dropdown: the marker selects `/v1/media/models` instead of chat models.
    if (request.api === MEDIA_MODELS_DISCOVERY_API) {
      const media = new MojieMediaClient({
        baseURL: request.baseURL ?? current.baseURL,
        apiKey,
        blockedImageModels,
      })
      return (await media.listModels(signal)).map((id) => ({ id }))
    }
    return discoverDraftModels(current, { ...request, apiKey }, signal)
  })
  ctx.effect(() => ctx.llm.registerAdapter([...PROVIDER_ROUTES], adapter))
  // Settings writes commit volatile fields in place instead of remounting the
  // plugin. The model picker caches the advertised catalog and relies on
  // `llm/models-updated` to invalidate it, so announce every write that changes
  // which models this provider advertises or how they are displayed.
  const onVolatileUpdate = ctx.on.bind(ctx) as unknown as (
    event: 'loader/volatile-update',
    listener: (paths: readonly (readonly string[])[]) => void,
  ) => () => void
  ctx.effect(() => onVolatileUpdate('loader/volatile-update', (paths) => {
    if (!paths.some((path) => MODEL_CATALOG_CONFIG_FIELDS.has(path[0] ?? ''))) return
    ctx.emit('llm/models-updated', PROVIDER_ROUTES[0]!)
  }), 'mojie: model catalog notifications')

  // Native image generation. These registrations are optional services: the
  // provider route keeps working in compositions without a tool registry, a
  // command registry, or a skill registry, and each one disappears with the
  // plugin's fiber.
  const media = async (): Promise<MojieMediaClient> => {
    const current = readConfig()
    return new MojieMediaClient({
      baseURL: current.baseURL,
      apiKey: await resolveCredential(ctx, current.apiKeyEnv),
      pollIntervalMs: current.imagePollIntervalMs,
      taskTimeoutMs: current.imageTaskTimeoutMs,
      blockedImageModels,
    })
  }
  if (initial.imageTools) {
    ctx.inject(['tools'], (scoped) => {
      registerImageTools(scoped, {
        config: readConfig,
        media,
        attachments: () => scoped.get('attachments'),
        // A generated picture belongs to the calling Session's directory; the
        // working-directory service owns the effective path. Without a Session
        // identity there is no directory to write into, so the tool falls back
        // to the attachment store instead of guessing the process directory.
        sessionDirectory: async (agent, signal) => {
          const workingDirectory = scoped.get('workingDirectory') as {
            ensure?(agent: unknown, signal?: AbortSignal): Promise<string>
          } | undefined
          if (workingDirectory?.ensure === undefined) {
            throw new Error('this host has no working-directory service')
          }
          if (agent === undefined) {
            throw new Error('this call has no Session identity')
          }
          return await workingDirectory.ensure(agent, signal)
        },
      })
    })
    // `/image` is the human entry: it talks to the media gateway directly, so the
    // prompt is not rewritten and the chosen model is honored per call.
    ctx.inject(['commands'], (scoped) => {
      registerImageCommand(scoped, {
        config: readConfig,
        media,
        attachments: () => scoped.get('attachments'),
        settingsNamespace: SETTINGS_NS,
      })
    })
  }

  // Account read (`GET /v1/management`): balance and the identity the platform
  // discloses. Deliberately outside the `imageTools` gate — a balance question
  // must stay answerable when image generation is off, and exactly when a
  // request has just failed with 402. Like the image registrations, both
  // surfaces disappear with the plugin's fiber, and each reads the live
  // credential per call so a saved key applies immediately.
  const account = async (signal?: AbortSignal): Promise<MojieAccount> => {
    const current = readConfig()
    return await new MojieManagementClient({
      baseURL: current.baseURL,
      apiKey: await resolveCredential(ctx, current.apiKeyEnv),
    }).getAccount(signal)
  }
  ctx.inject(['tools'], (scoped) => {
    registerAccountTools(scoped, { account })
  })
  ctx.inject(['commands'], (scoped) => {
    registerAccountCommand(scoped, { account })
  })
  // The Settings page (Models card strip and the “Mojie 余额” section) reads the
  // balance through this same-origin route, so the browser never holds the API
  // key. A composition without a web server keeps the tool and the command.
  registerAccountRoute(ctx, {
    account,
    warn: (message) => { ctx.logger.warn(message) },
  })

  // DSH's own file-reference guidance teaches `![Description](</absolute/path>)`;
  // on Windows that literalism produces `/F:/…`, which the client resolves to
  // `F:\F:\…` and the picture fails to load. Tool text cannot outrank system
  // guidance, so the correction is registered as a prompt section beside it.
  registerWindowsPathGuidance(ctx)
}
