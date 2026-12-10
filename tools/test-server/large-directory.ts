// Shared by the loopback regression test and the standalone simulator fixture.
export const largeDirectoryRows = Array.from({length: 2500}, (_, index) => ({
  path: [`section-${Math.floor(index / 50)}`, ...(index === 0 ? ['unpublished-parent'] : []), `entry-${index}`],
  metadata: {name: `Entry ${index}`, summary: 'Synthetic document metadata. '.repeat(68)},
}))
largeDirectoryRows.push(
  ...Array.from({length: 50}, (_, index) => ({
    path: [`section-${index}`],
    metadata: {name: `Section ${index}`, summary: ''},
  })),
)
