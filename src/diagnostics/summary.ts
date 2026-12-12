// This is a clipboard allowlist, not a log collector. Never pass an exception,
// request, storage record, or application state object to the formatter.
const unavailable = 'Unavailable'
const maxRecentErrors = 10

const errorLabels = {
  'screen-unexpected': 'Screen: unexpected error',
  'app-unexpected': 'App: unexpected error',
  'clipboard-write': 'Clipboard: write failed',
  unknown: 'App: unknown error',
} as const

type ErrorCode = keyof typeof errorLabels

export function createDiagnosticHistory() {
  let entries: ErrorCode[] = []
  return {
    record(code: ErrorCode) {
      // Fail closed even if a JS caller supplies an out-of-contract value.
      const safe = typeof code === 'string' && Object.hasOwn(errorLabels, code) ? code : 'unknown'
      entries = [safe, ...entries].slice(0, maxRecentErrors)
    },
    read(): readonly ErrorCode[] {
      return entries.slice()
    },
  }
}

export type AppDiagnosticFacts = {
  // These four fields come only from the installed app and device metadata.
  version?: string
  build?: string
  phoneModel?: string
  iosVersion?: string
  // Effective service URLs, never request URLs. Only hostname is exposed.
  seedServer?: string
  agentServer?: string
  notificationServer?: string | null
}

function serviceHost(value: string | null | undefined): string {
  if (value === null) return unavailable
  if (!value) return 'Not configured'
  try {
    const {protocol, hostname} = new URL(value)
    if ((protocol === 'https:' || protocol === 'http:') && /^[a-z0-9.:[\]-]+$/i.test(hostname)) {
      return hostname.toLowerCase()
    }
  } catch {
    // Malformed settings must never reach the clipboard as raw strings.
  }
  return unavailable
}

function installedVersion(value: string | undefined): string {
  return value && value.length <= 32 && /^\d+(?:\.\d+){0,4}$/.test(value) ? value : unavailable
}

export function appDiagnosticRows(facts: AppDiagnosticFacts) {
  return {
    Version: installedVersion(facts.version),
    Build: installedVersion(facts.build),
    'Seed server': serviceHost(facts.seedServer),
    'Agent server': serviceHost(facts.agentServer),
    'Notification server': serviceHost(facts.notificationServer),
  }
}

export function formatDiagnostics(facts: AppDiagnosticFacts, readHistory: () => readonly ErrorCode[]): string {
  let recentErrors: string
  try {
    const lines = readHistory().slice(0, maxRecentErrors).map((code) =>
      `- ${typeof code === 'string' && Object.hasOwn(errorLabels, code) ? errorLabels[code] : errorLabels.unknown}`,
    )
    recentErrors = lines.length ? lines.join('\n') : 'No recent errors'
  } catch {
    recentErrors = unavailable
  }
  const rows = {
    ...appDiagnosticRows(facts),
    'Phone model': facts.phoneModel && /^(?:iPhone|iPad)(?:\d{1,3},\d{1,3})?$/.test(facts.phoneModel)
      ? facts.phoneModel
      : unavailable,
    'iOS version': installedVersion(facts.iosVersion),
  }
  return [...Object.entries(rows).map(([label, value]) => `${label}: ${value}`), `Recent errors:\n${recentErrors}`].join('\n')
}

export async function copyDiagnostics(
  summary: string,
  writeLocalText: (text: string) => Promise<boolean>,
): Promise<boolean> {
  try {
    return (await writeLocalText(summary)) === true
  } catch {
    return false
  }
}
