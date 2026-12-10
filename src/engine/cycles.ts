/** A node in the search: its edges, how many are followed, and whether one is a loop. */
interface Frame<T> {
  node: T;
  targets: readonly T[];
  next: number;
  self: boolean;
}

/** Tarjan's bookkeeping over one graph. */
class Search<T> {
  readonly index = new Map<T, number>();
  readonly out: T[][] = [];
  private readonly low = new Map<T, number>();
  private readonly stack: T[] = [];
  private readonly onStack = new Set<T>();
  private counter = 0;
  private readonly edges: (node: T) => readonly T[];

  constructor(edges: (node: T) => readonly T[]) {
    this.edges = edges;
  }

  /** Starts on a node not reached before. */
  open(node: T): Frame<T> {
    this.index.set(node, this.counter);
    this.low.set(node, this.counter++);
    this.stack.push(node);
    this.onStack.add(node);
    return { node, targets: this.edges(node), next: 0, self: false };
  }

  /** Follows the frame's next edge: a frame for the node at its end, if that is reached first. */
  follow(frame: Frame<T>): Frame<T> | undefined {
    const target = frame.targets[frame.next++] as T;
    if (target === frame.node) frame.self = true;
    if (!this.index.has(target)) return this.open(target);
    if (this.onStack.has(target)) this.lower(frame.node, this.index.get(target) as number);
    return undefined;
  }

  /** Once a node's edges are all followed: its component, if it is the first node of one. */
  close(frame: Frame<T>, parent: Frame<T> | undefined): void {
    const low = this.low.get(frame.node) as number;
    if (parent) this.lower(parent.node, low);
    if (low !== this.index.get(frame.node)) return;
    const component: T[] = [];
    let member: T;
    do {
      member = this.stack.pop() as T;
      this.onStack.delete(member);
      component.push(member);
    } while (member !== frame.node);
    if (component.length > 1 || frame.self) this.out.push(component);
  }

  private lower(node: T, to: number): void {
    this.low.set(node, Math.min(this.low.get(node) as number, to));
  }
}

/**
 * The strongly connected components of a directed graph with at least one cycle in them: groups
 * of two or more nodes that reach each other, and single nodes with an edge to themselves.
 * Iterative Tarjan, so long chains cannot overflow the stack.
 */
export function cycles<T>(nodes: Iterable<T>, edges: (node: T) => readonly T[]): T[][] {
  const search = new Search(edges);
  for (const root of nodes) {
    if (search.index.has(root)) continue;
    const work = [search.open(root)];
    while (work.length) {
      const frame = work[work.length - 1] as Frame<T>;
      if (frame.next < frame.targets.length) {
        const reached = search.follow(frame);
        if (reached) work.push(reached);
        continue;
      }
      work.pop();
      search.close(frame, work[work.length - 1]);
    }
  }
  return search.out;
}
