import {createPublicationFixture, fixtureUid, type PublicationSpec} from './read15'

// Loopback only. Model a Resource's published block attributes, NOT a synthetic app-state response.
export function createRead22Fixture() {
  const specs: Record<string, PublicationSpec> = {
    '': {metadata: {name: 'Field guides'}, text: 'READ22 fixture home.'},
  }
  for (const [path, style, count] of [
    ['atlas', 'Card', 60],
    ['register', 'List', 3],
    ['ledger', 'Table', 3],
    ['empty', 'Table', 0],
  ] as const) {
    specs[path] = {
      metadata: {name: `Field guide: ${path}`},
      text: '',
      isCollection: true,
      content: [
        {
          block: {
            id: 'children',
            type: 'Query',
            attributes: {
              style,
              banner: true,
              columnCount: 2,
              query: {
                includes: [{space: fixtureUid, path: `/${path}`, mode: 'Children'}],
                sort: [{term: 'updated', reverse: true}],
                limit: path === 'register' ? 2 : 75,
              },
              table: {
                columns: ['Status', 'Rank', 'tags'].map((key) => ({
                  id: key === 'tags' ? 'tags' : `metadata:${key}`,
                  visible: true,
                })),
              },
            },
          },
          children: [],
        },
      ],
    }
    // Reverse pairs on the wire; dates tie in threes, including rows 49–51 across the window boundary.
    for (let i = 0; i < count; i++) {
      const n = i % 2 === 0 && i + 1 < count ? i + 2 : i % 2 === 1 ? i : i + 1
      const id = String(n).padStart(2, '0')
      specs[`${path}/sample-${id}`] = {
        text: `Field notes for sample ${id}.`,
        updateTime: {seconds: String(1735689600 - Math.floor((n - 1) / 3) * 86400), nanos: 0},
        metadata: {
          name: `Sample ${id}`,
          summary: n === 60 ? 'A solitary Moonflower in the index.' : `Field observations ${id}.`,
          ...(n % 5 !== 0 && {Status: n % 2 ? 'Open' : 'Done'}),
          ...(n % 4 !== 0 && {Rank: n % 3 === 0 ? 10 : 2}),
          tags: n % 3 === 0 ? ['Blue', 'Gold'] : n % 3 === 1 ? ['Blue'] : ['Gold'],
        },
      }
    }
  }
  return createPublicationFixture(fixtureUid, specs, 'READ22')
}

let fixture = createRead22Fixture()
let server: ReturnType<typeof Bun.serve> | undefined

/** Exact posts control requests to its combined server; the app reads only this isolated origin. */
export function read22Control(url: URL): Response {
  switch (url.pathname) {
    case '/read22/start':
      fixture = createRead22Fixture()
      server ??= Bun.serve({hostname: '127.0.0.1', port: 4793, fetch: (req) => fixture.handle(req)})
      return Response.json({ok: true})
    case '/read22/fail-atlas-once':
      fixture.failNextChildren('atlas')
      return Response.json({ok: true})
    case '/read22/assert-index-only': {
      // Called BEFORE opening a row. Check that local controls/windows neither refetch membership
      // nor resolve individual child resources/metadata, even those outside the initial window.
      const c = fixture.snapshot()
      const childReads = Object.keys(c.byRequest).filter((r) => decodeURIComponent(r).includes('/sample-'))
      const ok = c.byPath['/api/QueryBlock'] === 1 && c.rejected === 0 && c.sideEffects === 0 && !childReads.length
      return Response.json({ok, counts: c, childReads}, {status: ok ? 200 : 409})
    }
    default:
      return Response.json({error: 'Unknown READ22 control'}, {status: 404})
  }
}
