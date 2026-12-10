// Start from the fix checkout; point both simulator builds at the same fixture (without the Contract runner).
// ./dev tools/test-server/record-large-directory.ts
import {createRead15Fixture, fixtureUid} from './read15'

const {handle} = createRead15Fixture('large', true)
const server = Bun.serve({
  hostname: '127.0.0.1',
  port: 4791,
  idleTimeout: 35, // Let the client's 15 s timeout fire before the fixture closes the socket.
  async fetch(request) {
    const response = await handle(request)
    const url = new URL(request.url)
    const directoryRead = request.method === 'POST' && url.pathname === '/api/QueryDocuments' ||
      request.method === 'GET' && url.pathname === '/api/Query' && url.searchParams.get('includes')?.includes('AllDescendants')
    if (!directoryRead || !response.ok) return response
    const body = await response.arrayBuffer()
    // Simulate time to transfer the response at the same bandwidth for both APIs. Other reads are immediate.
    console.log(`${url.pathname}: ${body.byteLength} bytes`)
    await Bun.sleep(body.byteLength / 240)
    return new Response(body, {status: response.status, headers: response.headers})
  },
})
console.log(`Open http://127.0.0.1:${server.port}/hm/${fixtureUid}; search for Entry 2499`)
