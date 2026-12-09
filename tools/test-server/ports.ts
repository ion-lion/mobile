// Where the combined test server and its fixtures listen. Exact's test runner starts tools/test-server with PORT set
// to the port of app.ts's SEED_TEST_SERVER (4790 unless a run chose others, tools/test-ports.mjs). READ15's two site
// fixtures take the next two ports, as the test files' 4791 and 4792 are rewritten for that run.

/** The combined test server's port. */
export const PORT = Number(process.env.PORT || 4790)
/** The combined test server's origin. */
export const ORIGIN = `http://127.0.0.1:${PORT}`
/** READ15's primary and secondary synthetic site ports. */
export const READ15_PORTS = [PORT + 1, PORT + 2] as const
/** Contact-name fixture, isolated from the existing Contacts/read mocks. */
export const CONTACT_NAME_PORT = PORT + 4
