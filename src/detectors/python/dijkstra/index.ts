import type { Node } from "web-tree-sitter";
import type { DetectionResult, Detector } from "../../../core/types.ts";
import { args, children, field, names, parts, unwrap } from "../../../utils/python/ast.ts";
import { assignment, id, importedCall, line, op, scanPython, statements } from "../../../utils/python/scan.ts";
import { cell } from "../../../utils/python/subscript.ts";
import {
  coordinate, costOf, entry, heapName, matches, sameCost, staleStore, targetPoint, validCost,
  type Cost, type Neighbors, type Popped,
} from "./expressions.ts";

type Dijkstra = DetectionResult<"Dijkstra", {
  while: number; pop: number; stale?: number; neighbors: number;
  candidate: number; relax: number; update: number; push: number;
}>;

interface Relaxation {
  store: string;
  point: string[];
  cost: Cost;
  line: number;
  update?: number;
}

interface State {
  heap: string;
  start: number;
  calls: ReadonlyMap<number, string>;
  source: Popped;
  stale?: { store: string; line: number };
  neighbors: Neighbors;
  costs: Map<string, Cost>;
  relax?: Relaxation;
}

function improvement(test: Node, state: State, truth: boolean): Relaxation | undefined {
  test = unwrap(test);
  if (test.type !== "comparison_operator" || children(test).length !== 2) return;
  const [left, right] = children(test);
  // if new < dist[v] と if new >= dist[v]: continue の後は同じ更新条件。
  const forward = op(test) === (truth ? "<" : ">=");
  if (!forward && op(test) !== (truth ? ">" : "<=")) return;
  const ref = cell(forward ? right : left);
  if (!ref || ref.store === state.heap || (state.stale && state.stale.store !== ref.store)) return;
  const { source, neighbors, costs } = state;
  const point = targetPoint(ref.indices, source, neighbors);
  const cost = costOf(forward ? left : right, source, neighbors, costs);
  if (!point || !cost || !validCost(cost, ref.store, source, point)) return;
  return { store: ref.store, point, cost, line: line(test) };
}

function pushed(node: Node, state: State): Dijkstra | undefined {
  const { relax, neighbors, source, costs, stale } = state;
  if (!relax?.update || state.calls.get(node.id) !== "heapq.heappush") return;
  const input = args(node);
  if (input.length !== 2 || id(input[0]) !== state.heap) return;
  const item = entry(input[1]);
  if (!item || !matches(item.point, relax.point)) return;
  const ref = cell(item.cost);
  const stored = ref?.store === relax.store && matches(ref.indices, relax.point);
  if (!stored && !sameCost(costOf(item.cost, source, neighbors, costs), relax.cost)) return;
  return {
    algorithm: "Dijkstra", confidence: stale || relax.cost.base ? "high" : "medium",
    evidence: {
      while: state.start, pop: source.line, ...(stale && { stale: stale.line }),
      neighbors: neighbors.line, candidate: relax.cost.line, relax: relax.line,
      update: relax.update, push: line(node),
    },
  };
}

function scanEdges(block: Node, state: State): Dijkstra | undefined {
  const { source, neighbors, costs } = state;
  for (const stmt of statements(block)) {
    if (["continue_statement", "return_statement", "break_statement"].includes(stmt.type)) return;
    if (stmt.type === "if_statement") {
      const test = field(stmt, "condition");
      const body = field(stmt, "consequence");
      const nested: State = {
        ...state, costs: new Map(costs),
        neighbors: { ...neighbors, coordinates: new Map(neighbors.coordinates) },
        relax: improvement(test, state, true) ?? (state.relax && { ...state.relax }),
      };
      const found = scanEdges(body, nested);
      if (found) return found;
      if (children(body).at(-1)?.type === "continue_statement") {
        state.relax = improvement(test, state, false) ?? state.relax;
      }
    }
    const pair = assignment(stmt);
    if (pair) {
      const { left, right } = pair;
      const ref = cell(left);
      const { relax } = state;
      if (relax && ref?.store === relax.store && matches(ref.indices, relax.point)) {
        if (sameCost(costOf(right, source, neighbors, costs), relax.cost)) relax.update = line(stmt);
        else state.relax = undefined;
      }
      const variables = names(left);
      const values = parts(right);
      for (const [i, name] of variables.entries()) {
        if ([state.heap, source.cost, ...source.point, ...neighbors.variables].includes(name)) return;
        if (relax?.point.includes(name) || relax?.store === name) state.relax = undefined;
        const cost = values[i] && costOf(values[i], source, neighbors, costs);
        if (cost) costs.set(name, cost);
        else costs.delete(name);
        const base = values[i] && coordinate(values[i], source, neighbors);
        if (base) neighbors.coordinates.set(name, base);
        else neighbors.coordinates.delete(name);
      }
    }
    if (stmt.type === "call") {
      const found = pushed(stmt, state);
      if (found) return found;
    }
  }
}

function detectLoop(node: Node, calls: ReadonlyMap<number, string>): Dijkstra | undefined {
  const heap = heapName(field(node, "condition"));
  if (!heap) return;
  let source: Popped | undefined;
  let stale: State["stale"];
  for (const stmt of statements(field(node, "body"))) {
    if (["break_statement", "continue_statement", "return_statement"].includes(stmt.type)) return;
    const pair = assignment(stmt);
    if (pair && calls.get(pair.right.id) === "heapq.heappop") {
      const inputs = args(pair.right);
      const item = entry(pair.left);
      if (inputs.length !== 1 || id(inputs[0]) !== heap || !item) return;
      const point = item.point.map(id);
      const cost = id(item.cost);
      if (!cost || !point.every(Boolean) || new Set([heap, cost, ...point]).size !== 2 + point.length) return;
      source = { point, cost, line: line(stmt) };
      stale = undefined;
      continue;
    }
    if (!source) continue;
    const reserved = [heap, source.cost, ...source.point];
    if (pair && names(pair.left).some(v => reserved.includes(v))) return;
    if (stmt.type === "if_statement" &&
        children(field(stmt, "consequence")).at(-1)?.type === "continue_statement") {
      const store = staleStore(field(stmt, "condition"), source);
      if (store) stale = { store, line: line(stmt) };
    }
    if (stmt.type !== "for_statement") continue;
    const variables = names(field(stmt, "left"));
    const edges = cell(field(stmt, "right"));
    const graph = !!edges && matches(edges.indices, source.point);
    if (!variables.length || variables.some(v => reserved.includes(v)) || (!graph && source.point.length !== 2)) continue;
    const found = scanEdges(field(stmt, "body"), {
      heap, calls, source, start: line(node), stale, costs: new Map(),
      neighbors: { graph, variables, line: line(stmt), coordinates: new Map() },
    });
    if (found) return found;
  }
}

export function detectDijkstra(root: Node): Dijkstra[] {
  const results: Dijkstra[] = [];
  const calls = new Map<number, string>();
  const loops: Node[] = [];
  // while の途中で別名が上書きされても、各呼び出し時点の import だけを使う。
  scanPython(root, (node, _, imports) => {
    if (node.type === "while_statement") loops.push(node);
    if (node.type !== "call") return;
    const fn = importedCall(node, imports);
    if (fn === "heapq.heappop" || fn === "heapq.heappush") calls.set(node.id, fn);
  });
  if (calls.size >= 2) {
    for (const loop of loops) {
      const result = detectLoop(loop, calls);
      if (result) results.push(result);
    }
  }
  return results;
}

export const dijkstraDetector = {
  id: "dijkstra", language: "python", displayName: "Dijkstra", detect: detectDijkstra,
} as const satisfies Detector<Dijkstra>;
