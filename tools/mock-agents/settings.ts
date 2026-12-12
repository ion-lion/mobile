// The mock agents server's origin: app.ts's SEED_AGENTS_MOCK setting, which Exact passes to the test server, else
// the default that src/fixture-origins.ts also uses.
export const MOCK_AGENTS_URL = process.env.SEED_AGENTS_MOCK || 'http://127.0.0.1:3068'

export const MOCK_AGENTS_ALT_URL = process.env.SEED_AGENTS_MOCK_ALT || 'http://127.0.0.1:3069'
