export type DiscoveryKind = 'App' | 'Tool' | 'Trigger'

/** Match only an indexed resource's declared type, never its path, name or parent. */
export function discoveryKind(type: unknown): DiscoveryKind | undefined {
  switch (type) {
    case 'hm://hyper.media/app': return 'App'
    case 'hm://hyper.media/tool': return 'Tool'
    case 'hm://hyper.media/trigger': return 'Trigger'
  }
}
