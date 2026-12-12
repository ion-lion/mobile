import type {Sources} from '../../app.contract.d.ts'
import {cachedNotifyService} from '../activity/client'
import {appDiagnosticRows, copyDiagnostics, createDiagnosticHistory, formatDiagnostics, type AppDiagnosticFacts} from './summary'

export const diagnosticHistory = createDiagnosticHistory()

type Native = {available?: boolean; later(request: Record<string, unknown>): Promise<unknown>}

async function facts(seedServer: string, agentServer: string, native?: Native | null): Promise<AppDiagnosticFacts> {
  const services = {seedServer, agentServer, notificationServer: cachedNotifyService(seedServer)}
  if (!native?.available) return services
  try {
    const metadata = await native.later({op: 'appDiagnosticMetadata'}) as Partial<AppDiagnosticFacts>
    return {
      ...services,
      version: metadata.version,
      build: metadata.build,
      phoneModel: metadata.phoneModel,
      iosVersion: metadata.iosVersion,
    }
  } catch {
    return services
  }
}

export const diagnosticsSources: Partial<Sources> = {
  meReadAbout: async ([seedServer, agentServer, active], _store, _storage, native) => {
    const rows = appDiagnosticRows(active ? await facts(seedServer, agentServer, native) : {})
    return {
      version: rows.Version, build: rows.Build, seed: rows['Seed server'],
      agent: rows['Agent server'], notification: rows['Notification server'],
    }
  },
  meCopyDiagnostics: async ([seedServer, agentServer, visit], _store, _storage, native) => {
    const summary = formatDiagnostics(await facts(seedServer, agentServer, native), diagnosticHistory.read)
    const ok = await copyDiagnostics(summary, async (text) => {
      if (!native?.available) return false
      const reply = await native.later({op: 'copyAppDiagnostics', text}) as {ok?: boolean}
      return reply.ok === true
    })
    if (!ok) diagnosticHistory.record('clipboard-write')
    return {ok, visit}
  },
}
