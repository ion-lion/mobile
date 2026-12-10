// Synthetic B1–B6 inspection page. Keep IDs stable for the small-phone accessibility journey.
// The referenced asset is deliberately absent: a successful render is not proof of media recovery.
export function richReading(site: string, version: string) {
  const target = `hm://${site}/future-block?v=${version}`
  const missing = `ipfs://${version}`
  const node = (id: string, type: string, text = '', extra: Record<string, unknown> = {}) => ({block: {id, type, text, ...extra}})
  const tableRow = (id: string, left: string, right: string, isHeader: boolean) => ({
    ...node(id, 'TableRow', '', {attributes: {isHeader}}), children: [
      node(id + 'a', 'Paragraph', left, {attributes: {columnId: 'first'}}),
      node(id + 'b', 'Paragraph', right, {attributes: {columnId: 'second'}}),
    ],
  })
  return [
    node('heading', 'Heading', 'Field notes'),
    {...node('group', 'Group'), children: [{...node('list', 'Slot', '', {attributes: {childrenType: 'Ordered'}}), children: [
      node('one', 'Paragraph', 'First observation'), node('two', 'Paragraph', 'Second observation'),
    ]}]},
    node('code', 'Code', 'x < 2'), node('math', 'Math', 'x² + y²'),
    {...node('table', 'Table'), children: [node('first', 'TableColumn'), node('second', 'TableColumn'),
      tableRow('header', 'Station', 'Reading', true), tableRow('sample', 'North ridge', '12 degrees', false)]},
    node('image', 'Image', 'North ridge at sunrise', {link: missing, attributes: {name: 'Ridge photograph'}}),
    node('video', 'Video', 'Wind on the ridge', {link: missing}), node('file', 'File', 'observations.csv', {link: missing}),
    node('link', 'Link', 'Historical note', {link: target}), node('button', 'Button', 'Open note', {link: target}),
    node('embed', 'Embed', '', {link: target, attributes: {view: 'Card'}}),
    node('web', 'WebEmbed', 'Ridge map', {link: 'https://example.invalid/map'}),
    node('nostr', 'Nostr', 'Field report', {link: 'nostr:fixture'}),
    node('query', 'Query', '', {attributes: {query: {includes: [{space: site, path: '/rich-reading', mode: 'Children'}]}}}),
    node('future', 'FutureWidget', 'Instrument reading', {link: target}),
    node('marks', 'Paragraph', '🌄 North ridge · link · ￼', {annotations: [
      ...['Bold', 'Italic', 'Underline', 'Strike', 'Code', 'Range', 'TextColor', 'BackgroundColor', 'TextSize', 'TextFamily'].map(type =>
        ({type, starts: [2], ends: [7]})), {type: 'Link', starts: [16], ends: [20], link: target},
      {type: 'Embed', starts: [23], ends: [24], link: `hm://${site}`},
    ]}),
  ]
}
