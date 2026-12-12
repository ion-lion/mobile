// Contract-test fixture origins that data sources check against. app.ts sets them from its build settings
// (SEED_TEST_SERVER, SEED_AGENTS_MOCK); a production build keeps these defaults.

/** The fixture origins in effect for this build. */
export const fixtureOrigins = {
  /** The mock agents server (tools/mock-agents), one of two servers the /agents-test identity may use. */
  agentsMock: 'http://127.0.0.1:3068',
  agentsMockAlt: 'http://127.0.0.1:3069',
}

/** Sets the fixture origins from app.ts's build settings, once, before any source runs. */
export function setFixtureOrigins(origins: typeof fixtureOrigins) {
  Object.assign(fixtureOrigins, origins)
}
