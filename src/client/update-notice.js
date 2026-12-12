/**
 * Update reminder surfaces for the Mojie provider.
 *
 * The toast is registered in the frame-wide `shell.overlay` slot, the seat
 * DSH's own release prompt and plugin-manager refresh toast use, so it sits
 * above the app without touching another plugin's DOM. The Models card adds a
 * quieter line, and the “Mojie 余额” page carries the installed version with the
 * manual check.
 *
 * None of these surfaces can switch the reminder off for good: an available
 * release is reported on every launch until it is installed. The card can still
 * be closed for the page it is on, which is a per-render decision and not stored.
 *
 * @module @mojieai/dsh-mojie-model-provider/client/update-notice
 */

import { createElement as h, Fragment, useEffect, useState } from 'react'
import {
  Dialog,
  IconButton,
  LinkButton,
  PrimaryButton,
  SecondaryButton,
  cls,
} from './native-ui.js'
import { PACKAGE_NAME, PACKAGE_PAGE } from './update-check.js'

/**
 * Where the “closed this window” flag lives.
 *
 * `sessionStorage` and not `localStorage`: the flag must die with the window, so
 * a DSH relaunch asks again. That is the whole mechanism behind “close it for
 * now, is not the same as ignore it forever”.
 */
const CLOSED_KEY = 'mojie.update.closed'

/**
 * Whether this window already closed the reminder.
 * @returns {boolean} true when the card was closed since this window opened.
 */
export function isReminderClosed() {
  try {
    return typeof sessionStorage !== 'undefined' && sessionStorage.getItem(CLOSED_KEY) === '1'
  } catch {
    // A blocked storage means “not closed”, which errs on reminding.
    return false
  }
}

/**
 * Remember that this window closed the reminder.
 * @returns {void}
 */
export function markReminderClosed() {
  try {
    if (typeof sessionStorage !== 'undefined') sessionStorage.setItem(CLOSED_KEY, '1')
  } catch {
    // Losing the flag only costs one extra reminder in this window.
  }
}

/**
 * Follow one update store without pulling in the shell's store primitives.
 * @param {object | undefined} update - the reminder store, when the plugin has one.
 * @returns {object | undefined} the current snapshot.
 */
export function useUpdateSnapshot(update) {
  const [snapshot, setSnapshot] = useState(() => update?.getSnapshot())
  useEffect(() => {
    if (update === undefined) return undefined
    setSnapshot(update.getSnapshot())
    return update.subscribe(() => { setSnapshot(update.getSnapshot()) })
  }, [update])
  return snapshot
}

/**
 * Open the installed bundle's page on the Plugins panel, when the current peer
 * may use it.
 * @param {object | undefined} ctx - the browser plugin context.
 * @returns {boolean} whether a page was opened.
 */
export function openPluginPage(ctx) {
  const navigation = ctx?.get?.('pluginNavigation')
  if (navigation === undefined || typeof navigation.openBundle !== 'function') return false
  navigation.openBundle(PACKAGE_NAME)
  return true
}

/**
 * Take the update the reminder is about.
 *
 * Two things happen, and neither may block the other: the contract only counts a
 * download the client reports, so that report is sent (fire and forget, it
 * survives the navigation), and the Plugins page is opened, since installing is
 * the only action a browser half can start. A peer without plugin management
 * gets the written instructions instead.
 * @param {object | undefined} store - reminder store that owns the report.
 * @param {object | undefined} ctx - browser plugin context.
 * @param {() => void} [onUnavailable] - shown when this peer cannot open the Plugins page.
 * @returns {boolean} whether the Plugins page was opened.
 */
export function startUpdate(store, ctx, onUnavailable) {
  void store?.notifyDownloadStarted?.()
  if (openPluginPage(ctx)) return true
  onUnavailable?.()
  return false
}

/**
 * The installed-version row on the “Mojie 余额” page.
 *
 * The row's single control answers the question the row is in: while the last
 * answer says this build is current — or says nothing yet — asking again is the
 * useful thing, so it reads 「检查更新」 and re-queries the platform. Once a newer
 * release is known, asking again is pointless and installing is what is left, so
 * it becomes 「立即更新」 and starts the update instead of re-checking.
 * @param {object} props - `update` store and browser plugin `ctx` for the update action.
 * @returns {object | null} the row, or null when the plugin has no store.
 */
export function MojieVersionRow({ update, ctx }) {
  const snapshot = useUpdateSnapshot(update)
  const [instructionsOpen, setInstructionsOpen] = useState(false)
  if (snapshot === undefined) return null
  const checking = snapshot.phase === 'checking'
  const available = snapshot.available === true
  const status = available
    ? `可更新 v${snapshot.latest}`
    : checking ? '检查中…'
      : snapshot.phase === 'failed' ? '检查失败'
        // Nothing has ever been asked, so the row cannot claim to be current.
        : snapshot.latest === undefined && snapshot.checkedAt === 0 ? '尚未检查'
          : '已是最新'
  const latest = snapshot.latest
  const label = available ? '立即更新' : checking ? '检查中…' : '检查更新'
  return h(Fragment, null, [
    h('div', { key: 'row', className: cls.accountRow, role: 'status', 'aria-live': 'polite' }, [
      h('span', { key: 'label', className: cls.accountLabel }, '插件版本'),
      h('div', { key: 'actions', className: cls.accountActions }, [
        h('span', { key: 'value', className: cls.hint }, `v${snapshot.current} · ${status}`),
        available
          ? h(PrimaryButton, {
            key: 'action',
            type: 'button',
            onClick: () => { startUpdate(update, ctx, () => { setInstructionsOpen(true) }) },
          }, label)
          : h(LinkButton, {
            key: 'action',
            type: 'button',
            disabled: checking,
            onClick: () => { void update.check?.({ force: true }) },
          }, label),
      ]),
    ]),
    latest === undefined ? null : h(UpdateInstructions, {
      key: 'instructions',
      latest,
      current: snapshot.current,
      open: instructionsOpen,
      onClose: () => { setInstructionsOpen(false) },
    }),
  ])
}

/**
 * The line the Models card shows while a newer release exists.
 *
 * Quiet by design: it only nudges, and names the page that owns the action, so
 * the settings surface keeps exactly one control that can start a check.
 * @param {object} props - `update` store.
 * @returns {object | null} the hint, or null when nothing is newer.
 */
export function MojieUpdateHint({ update }) {
  const snapshot = useUpdateSnapshot(update)
  if (snapshot?.available !== true) return null
  return h('div', { className: cls.updateHint, role: 'status' }, [
    h('span', { key: 'tag', className: cls.tag }, snapshot.forceUpdate === true ? '建议更新' : '可更新'),
    h('span', { key: 'text', className: cls.updateHintText }, `已发布 v${snapshot.latest}（当前 v${snapshot.current}），到「Mojie 余额」可检查更新。`),
  ])
}


/**
 * Fallback instructions used when the Plugins panel cannot be opened from here,
 * for example on a remote peer without plugin-management access.
 * @param {object} props - target version, dialog open state, and close callback.
 * @returns {object | null} the dialog, or null while closed.
 */
function UpdateInstructions({ latest, current, open, onClose }) {
  const [copied, setCopied] = useState(false)
  useEffect(() => {
    if (!open) setCopied(false)
  }, [open])
  const command = `dsh plugin --profile desktop add ${PACKAGE_NAME}@${latest}`
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(command)
      setCopied(true)
    } catch {
      // A denied clipboard leaves the command selectable in the dialog.
      setCopied(false)
    }
  }
  return h(Dialog, {
    open,
    title: '更新 Mojie 插件',
    description: `当前 v${current}，最新 v${latest}。更新后请重启 DSH。`,
    onClose,
    footer: [
      h(SecondaryButton, { key: 'copy', onClick: () => { void copy() } }, copied ? '已复制命令' : '复制命令'),
      h(SecondaryButton, {
        key: 'page',
        onClick: () => {
          if (typeof window !== 'undefined') window.open(PACKAGE_PAGE, '_blank', 'noopener')
        },
      }, '打开 npm 页面'),
      h(PrimaryButton, { key: 'done', onClick: onClose }, '知道了'),
    ],
  }, [
    h('ol', { key: 'steps', className: cls.updateSteps }, [
      h('li', { key: 'plugins' }, '在左侧「插件」页面找到 Mojie 插件，点卡片上的「更新」。若没有「更新」按钮，可能是新版本要求更高的 DSH 版本。'),
      h('li', { key: 'command' }, [
        '也可以在终端重装（tarball 安装同样适用）：',
        h('code', { key: 'code', className: cls.updateCommand }, command),
      ]),
    ]),
  ])
}

/**
 * Whether the reminder card belongs on screen.
 *
 * `hidden` covers two things: the window closed it, or the user went to the
 * Plugins page from it. Either way the silence lasts until this window ends —
 * the flag lives in `sessionStorage`, so the next DSH launch asks again. There is
 * deliberately no lasting refusal, because the update itself is not optional;
 * see {@link createUpdateStore}.
 * @param {object | undefined} snapshot - current store snapshot.
 * @param {boolean} [hidden] - whether this window already dismissed the card.
 * @returns {boolean} true when the card should render.
 */
export function isReminderVisible(snapshot, hidden = false) {
  if (snapshot === undefined || snapshot === null) return false
  if (snapshot.available !== true) return false
  if (typeof snapshot.latest !== 'string' || snapshot.latest.length === 0) return false
  return hidden !== true
}

/**
 * The frame-wide reminder toast and its fallback dialog.
 *
 * The card appears once per window. Closing it, or leaving for the Plugins page
 * from it, silences it until DSH is started again: the flag is kept in
 * `sessionStorage`, so nothing survives a relaunch and an update can never be
 * ignored for good — only put off for the rest of this run.
 * @param {object} props - injected `update` store and browser plugin `ctx`.
 * @returns {object | null} the toast while a newer release exists and this window has not dismissed it.
 */
export function MojieUpdateToast({ update, ctx }) {
  const snapshot = useUpdateSnapshot(update)
  const [instructionsOpen, setInstructionsOpen] = useState(false)
  // Lazy initializer: a reload inside the same window must not re-open the card.
  const [hidden, setHidden] = useState(isReminderClosed)
  const available = isReminderVisible(snapshot, hidden)
  if (snapshot === undefined) return null
  if (!available && !instructionsOpen) return null
  const goUpdate = () => {
    // Navigating is not an acknowledgement: the card steps aside for the rest of
    // this run so it cannot cover the Plugins list, and the next launch asks again.
    const opened = startUpdate(update, ctx, () => { setInstructionsOpen(true) })
    if (opened) {
      markReminderClosed()
      setHidden(true)
    }
  }
  return h(Fragment, null, [
    available ? h('aside', {
      key: 'toast',
      className: cls.updateToast,
      role: 'status',
      'aria-live': 'polite',
    }, [
      h('div', { key: 'head', className: cls.updateToastHead }, [
        h('span', { key: 'title', className: cls.updateToastTitle }, 'Mojie 插件有新版本'),
        h(IconButton, {
          key: 'close',
          // Closing quiets this run, not this version: the label must not read
          // like an opt-out of the release.
          'aria-label': '关闭（本次运行不再提示，下次打开仍会提示）',
          title: '关闭（本次运行不再提示，下次打开仍会提示）',
          onClick: () => {
            markReminderClosed()
            setHidden(true)
          },
        }, '×'),
      ]),
      h('p', { key: 'body', className: cls.updateToastText }, [
        h('span', { key: 'latest', className: cls.mono }, `v${snapshot.latest}`),
        ` 已发布（当前 v${snapshot.current}）。`,
      ]),
      snapshot.forceUpdate === true
        ? h('p', { key: 'force', className: cls.updateToastText }, '平台把这次更新标记为重要，建议尽快更新。')
        : null,
      h('div', { key: 'actions', className: cls.updateToastActions }, [
        h(PrimaryButton, { key: 'open', onClick: goUpdate }, '查看更新'),
      ]),
    ]) : null,
    snapshot.latest === undefined ? null : h(UpdateInstructions, {
      key: 'instructions',
      latest: snapshot.latest,
      current: snapshot.current,
      open: instructionsOpen,
      onClose: () => { setInstructionsOpen(false) },
    }),
  ])
}
