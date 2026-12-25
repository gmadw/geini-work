// 图模型：节点表 + 边表 + 分组。所有图类型解析后都落到这一层，布局与绘制只认它。

export function createGraph() {
  return { nodes: new Map(), edges: [], groups: [] }
}

export function addNode(graph, id, patch: any = {}) {
  const key = String(id ?? '').trim()
  if (!key) return null
  const existing = graph.nodes.get(key)
  if (existing) {
    // 只更新显式给出的字段：`B --> C` 这种裸引用不能把 B 已声明的标签和形状冲掉。
    if (patch.label != null) existing.label = patch.label
    if (patch.shape != null) existing.shape = patch.shape
    if (patch.members?.length) existing.members = patch.members
    if (patch.cls) existing.cls = patch.cls
    return existing
  }
  const node = {
    id: key,
    label: patch.label ?? key,
    shape: patch.shape ?? 'rect',
    members: patch.members ?? [],
    cls: patch.cls ?? '',
  }
  graph.nodes.set(key, node)
  return node
}

export function addEdge(graph, from, to, patch: any = {}) {
  const source = addNode(graph, from)
  const target = addNode(graph, to)
  if (!source || !target) return null
  const edge = {
    from: source.id,
    to: target.id,
    label: patch.label ?? '',
    style: patch.style ?? 'solid',
    arrow: patch.arrow ?? 'end',
    startMark: patch.startMark ?? '',
    endMark: patch.endMark ?? '',
  }
  graph.edges.push(edge)
  return edge
}

export function graphNodes(graph) {
  return [...graph.nodes.values()]
}

export function edgeKey(edge) {
  return `${edge.from}->${edge.to}`
}