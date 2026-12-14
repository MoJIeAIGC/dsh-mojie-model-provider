/**
 * Windows correction for the harness's local-file Markdown guidance.
 *
 * DSH ships one static guidance section (`DELIVERABLE_FILE_REFERENCES`) that
 * teaches `![Description](</absolute/path/to/image.png>)`. That template is a
 * POSIX absolute path: on Windows the real path is `F:/dir/image.png`, and a
 * model that follows the template literally writes `/F:/dir/image.png`. The Web
 * client reads a leading `/` as root-relative, so the request asks for
 * `F:\F:\dir\image.png`, the file route answers 404, and the picture renders as
 * "图片无法预览" (the chat client's `image.failed` label).
 *
 * A tool result cannot fix that: the model's system-level guidance outranks it,
 * and tool text is data rather than instruction. The prompt registry is the one
 * place a plugin can add the missing half of the rule, so this module registers
 * one short section immediately after the shipped file-reference guidance, on
 * Windows host processes only. Every word of it is about spelling a destination
 * that the client can resolve; it changes no tool and gains no capability.
 *
 * The section is deliberately unconditional while the plugin is installed: the
 * mistake it prevents is a property of this host, not of the Mojie provider, and
 * a session without a correct destination loses its image either way.
 *
 * @module @mojieai/dsh-mojie-model-provider/windows-path-guidance
 */

import type { Context } from '@deepseek-ai/cordis'

/** Stable name of this plugin's prompt section. */
export const WINDOWS_PATH_SECTION = 'mojie:windows-file-destinations'

/**
 * The correction, phrased as one paragraph the model can act on.
 *
 * It restates the two spellings that resolve (drive form, workspace-relative)
 * and names the one that does not, because the shipped example is exactly that
 * broken spelling once a Windows path is dropped into it.
 */
export const WINDOWS_PATH_GUIDANCE = [
  'Local file destinations on this Windows host keep the drive letter at the start of the destination.',
  'Where the guidance above shows </absolute/path/…>, that example is for POSIX hosts:',
  'on this host write an image as ![Description](<F:/dir/image.png>) or as a workspace-relative path such as ![Description](image.png),',
  'and write a file link as [Description](<F:/dir/file.ts>).',
  'Never write a destination such as /F:/dir/image.png: the leading slash is read as root-relative,',
  'so the target becomes F:\\F:\\dir\\image.png, the file is not found, and the image renders as a broken preview.',
].join(' ')

/** The one prompt-registry capability this module borrows. */
interface PromptSectionLike {
  readonly name: string
  readonly order: number
  readonly text: string
  readonly retirement?: string
}

/** Registry face used through a structural type, so the plugin needs no new dependency. */
interface SystemPromptLike {
  section(section: PromptSectionLike): () => void
  getSectionOrder?: (name: string) => number
}

/** Order of the harness's own file-reference guidance, used when the registry reports none. */
const FILE_REFERENCE_ORDER = 9000

/** Host platforms whose Markdown destinations need this correction. */
function needsGuidance(platform: NodeJS.Platform): boolean {
  return platform === 'win32'
}

/**
 * Register the Windows destination guidance while a prompt registry is mounted.
 *
 * A composition without `systemPrompt` (or a non-Windows host) registers nothing
 * and stays silent: the plugin never fails to load over an optional guidance.
 * @param ctx - plugin context.
 * @param platform - host platform, injectable for tests.
 * @returns whether a registration was attempted.
 */
export function registerWindowsPathGuidance(ctx: Context, platform: NodeJS.Platform = process.platform): boolean {
  if (!needsGuidance(platform)) return false
  let registered = false
  ctx.inject(['systemPrompt'], (scoped) => {
    const prompt = scoped.get('systemPrompt') as unknown as SystemPromptLike | undefined
    if (prompt === undefined || typeof prompt.section !== 'function') return
    const order = prompt.getSectionOrder?.( 'DELIVERABLE_FILE_REFERENCES') ?? FILE_REFERENCE_ORDER
    scoped.effect(
      () => prompt.section({
        name: WINDOWS_PATH_SECTION,
        order: order + 1,
        text: WINDOWS_PATH_GUIDANCE,
        retirement: 'The Windows local-file destination guidance no longer applies.',
      }),
      'mojie: Windows local-file destinations',
    )
    registered = true
  })
  return registered
}
