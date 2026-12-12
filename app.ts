// Seed on Exact: the data module. Each package exports `sources` from src/<pkg>/sources.ts;
// this file merges them (lead-owned; packages edit only inside their marked blocks).
// Grants must be literal here, or a build setting's const (the build reads them without running the module).
import type {Answer, Sources} from './app.contract.d.ts'
// >>> imports
import {sources as profile} from './src/profile/sources'
import {sources as activity} from './src/activity/sources'
import {sources as cryptoSources} from './src/crypto/sources'
import {sources as discuss} from './src/discuss/sources'
import {sources as me} from './src/me/sources'
import {bookmarkSources} from './src/read/bookmark-reader'
import {sources as contacts} from './src/contacts/sources'
import {sources as read} from './src/read/sources'
import {readTrailCommand} from './src/read/trail-source'
import {sources as appPublication} from './src/apps/sources'
import {sources as agentsSources} from './src/agents/sources'
import {sources as vault} from './src/vault/sources'
import {setFixtureOrigins} from './src/fixture-origins'
// <<< imports

// Contract-test fixtures (tools/test-server). Each is a build setting (app.json `env`) so concurrent test runs can each
// use their own ports (tools/test-ports.mjs). Unset, as in every production and TestFlight build, they are the fixed
// ports. TEST_SERVER must stay the first loopback URL in this file:
// Exact's test runner starts tools/test-server at it and sends `request` steps there.
export const TEST_SERVER = import.meta.env.SEED_TEST_SERVER ?? 'http://127.0.0.1:4790'
export const AGENTS_MOCK = import.meta.env.SEED_AGENTS_MOCK ?? 'http://127.0.0.1:3068'
export const AGENTS_MOCK_ALT = import.meta.env.SEED_AGENTS_MOCK_ALT ?? 'http://127.0.0.1:3069'
setFixtureOrigins({agentsMock: AGENTS_MOCK, agentsMockAlt: AGENTS_MOCK_ALT})

export const grants = [
  'net.fetch https:',
  // >>> grants
  'net.fetch https://hyper.media', // pkg:read production directory and fault-injection tests
  'net.fetch https://dev.hyper.media', // pkg:profile live dev tests
  `net.fetch ${TEST_SERVER}`, // pkg:activity local notify test server
  'secret.keep seed-keys',
  'secret.keep seed-read-recents',
  'secret.keep seed-agent-replies-seen-v1',
  'fs.write app:/tmp/document-export', // pkg:read; per-attempt export staging only
  'fs.read app:/data/read-trails.json',
  'fs.write app:/data/read-trails.json',
  `net.fetch ${AGENTS_MOCK}\nnet.fetch http:\nnet.websocket wss:\nnet.websocket ws:`, // pkg:agents (+ local daemons)
  'secret.keep seed-vault-kek',
  'fs.read app:/data/bookmarks-v1.json',
  'fs.write app:/data/bookmarks-v1.json',
  'fs.read app:/data/vault/envelope.json',
  'fs.write app:/data/vault',
  `net.fetch ${TEST_SERVER}`,
  // <<< grants
].join('\n')

const parts: Array<Partial<Sources>> = [
  // >>> parts
  profile,
  activity,
  cryptoSources,
  discuss,
  me,
  read,
  contacts,
  {readTrailCommand},
  bookmarkSources,
  agentsSources, // pkg:agents
  appPublication,
  vault,
  // <<< parts
]

const sources = Object.assign({}, ...parts) as Sources
export const answer: Answer = (source, args, store, storage, native) =>
  (sources as any)[source](args, store, storage, native)
