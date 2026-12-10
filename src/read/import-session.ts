import {importJob, previewImport, remainingImports, type ImportCandidate, type ImportOutcome, type ImportPlan, type ImportPort, type ImportTarget, type PublishedImport} from './import-plan'

export type ImportSource = {
  source: 'file' | 'folder' | 'web' | 'wxr'
  sourceName: string
  candidates: readonly ImportCandidate[]
  skipped: number
  wordpress?: {site: string; counts: {posts: number; pages: number; authors: number}}
}

type ImportState = {published: readonly PublishedImport[]} & (
  | {phase: 'source'; error?: string}
  | {phase: 'preparing'}
  | {phase: 'preview'; source: ImportSource; plan: ImportPlan; overwrite: boolean; error?: string}
  | {phase: 'running'; completed: number; total: number}
  | {phase: 'complete'}
  | {phase: 'partial'; outcome: ImportOutcome; source: ImportSource; error?: string}
)

const destinationKey = ({server, account, path}: ImportTarget) => JSON.stringify([server, account, path])
const reason = (error: unknown) => error instanceof Error ? error.message : 'Could not import this source.'

/** Sheet props only: never send source bytes or signed-write inputs to the view. */
function sheetState(state: ImportState, target: ImportTarget, overwriteAvailable: boolean) {
  const preview = state.phase === 'preview' ? state : undefined
  const partial = state.phase === 'partial' ? state : undefined
  const wordpress = preview?.source.wordpress
  const showPath = (path: readonly string[]) => `/${path.join('/')}`
  return {
    phase: state.phase,
    destination: showPath(target.path),
    sourceName: preview?.source.sourceName ?? '',
    wordpressSite: wordpress?.site ?? '',
    wordpressPosts: wordpress?.counts.posts ?? 0,
    wordpressPages: wordpress?.counts.pages ?? 0,
    wordpressAuthors: wordpress?.counts.authors ?? 0,
    isWordpress: preview?.source.source === 'wxr',
    overwriteAvailable,
    overwrite: preview?.overwrite ?? false,
    rows: preview?.plan.ready.map((entry) => ({
      title: entry.title, path: showPath(entry.destination), overwrite: entry.expectedVersion !== null,
    })) ?? [],
    skipped: preview ? [
      ...(preview.source.skipped ? [`${preview.source.skipped} source items skipped.`] : []),
      ...preview.plan.skipped.map(({title, reason}) => `${title}: ${reason}`),
      ...preview.plan.ready.flatMap(({title, warnings}) => (warnings ?? []).map(({message}) => `${title}: ${message}`)),
    ] : [],
    completed: state.phase === 'running' ? state.completed : 0,
    total: state.phase === 'running' ? state.total : 0,
    published: state.published.map(({title, address}) => ({title, address})),
    unattempted: partial?.outcome.unattempted.map((entry) => entry.title) ?? [],
    error: partial?.error ?? (partial?.outcome.failed
      ? `${partial.outcome.failed.entry.title}: ${partial.outcome.failed.reason}`
      : state.phase === 'source' ? state.error ?? '' : ''),
  }
}

/** One registry per running app, not per tab. All methods on a closed session are inert. */
export function createImportSessions(port: ImportPort, {allowOverwrite = false}: {allowOverwrite?: boolean} = {}) {
  const sessions = new Map<string, ReturnType<typeof session>>()
  function session(key: string, target: ImportTarget) {
    let state: ImportState = {phase: 'source', published: []}
    let current = true
    function close() {
      if (!current || state.phase === 'running') return
      current = false
      sessions.delete(key)
    }
    async function prepare(
      load: () => Promise<ImportSource>, overwrite: boolean,
      recover: (error: string) => ImportState,
    ) {
      const {published} = state
      state = {phase: 'preparing', published}
      try {
        const source = await load()
        if (!current) return
        // No update may be previewed until the supplied writer enforces a version precondition.
        overwrite = allowOverwrite && source.source === 'wxr' && overwrite
        const plan = await previewImport(target, source.candidates, {source: source.source, overwrite}, port)
        if (current) state = {phase: 'preview', published, source, plan, overwrite}
      } catch (error) {
        if (current) state = recover(reason(error))
      }
    }
    return {
      signer: target.signer,
      snapshot: () => state,
      sheet: () => sheetState(state, target, allowOverwrite),
      // Dismiss while running hides the sheet, but deliberately keeps the job.
      dismiss: close,
      prepare(load: () => Promise<ImportSource>) {
        if (!current || state.phase !== 'source') return
        const {published} = state
        return prepare(load, false, (error) => ({phase: 'source', error, published}))
      },
      setOverwrite(overwrite: boolean) {
        if (!current || !allowOverwrite || state.phase !== 'preview' || state.source.source !== 'wxr' || state.overwrite === overwrite) return
        const previous = state
        return prepare(async () => previous.source, overwrite, (error) => ({phase: 'source', published: previous.published, error}))
      },
      async confirm() {
        if (!current || state.phase !== 'preview' || !state.plan.ready.length) return
        const {source, plan, published} = state
        const outcome = await importJob(plan, port)((completed, total) => {
          state = {phase: 'running', published, completed, total}
        })
        const all = [...published, ...outcome.published]
        state = outcome.failed ? {phase: 'partial', published: all, outcome, source} : {phase: 'complete', published: all}
      },
      retryRemaining() {
        if (!current || state.phase !== 'partial') return
        const previous = state
        const source = {...previous.source, candidates: remainingImports(previous.outcome), skipped: 0}
        return prepare(async () => source, false, (error) => ({...previous, error}))
      },
    }
  }
  return {
    get(target: ImportTarget) {
      const existing = sessions.get(destinationKey(target))
      return existing?.signer === target.signer ? existing : undefined
    },
    open(target: ImportTarget) {
      const key = destinationKey(target)
      const existing = sessions.get(key)
      if (existing?.signer === target.signer) return existing
      if (existing) {
        // Other identities cannot take over an active job or see its preview/results.
        if (existing.snapshot().phase === 'running') return undefined
        existing.dismiss()
      }
      const opened = session(key, {...target, path: [...target.path]})
      sessions.set(key, opened)
      return opened
    },
  }
}
