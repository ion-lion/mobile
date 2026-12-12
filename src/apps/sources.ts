import type {SecretStore} from '../identity/index'
import {appCreateAccess, createApp} from './publication'

type Location = [configuredServer: string, readServer: string, signerUid: string, spaceUid: string, parentPath: string]
const destination = ([configuredServer, readServer, signerUid, spaceUid, parentPath]: Location) => ({
  configuredServer,
  readServer,
  signerUid,
  spaceUid,
  parentPath,
})

/** Exact resource/mutation. The runtime URL is document metadata, never a gateway override. */
export const sources = {
  appCreateAccess: (location: Location, store: SecretStore) => appCreateAccess(store, destination(location)),
  appCreate: (
    [configuredServer, readServer, signerUid, spaceUid, parentPath, name, description, runtimeUrl, nowMs]: [
      ...Location,
      string,
      string,
      string,
      number,
    ],
    store: SecretStore,
  ) =>
    createApp(store, {
      configuredServer,
      readServer,
      signerUid,
      spaceUid,
      parentPath,
      name,
      description,
      runtimeUrl,
      nowMs,
    }),
}
