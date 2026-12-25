import type { Node } from "web-tree-sitter";
import { args, children, field, parts, unwrap } from "../../../utils/python/ast.ts";
import { id, op } from "../../../utils/python/scan.ts";
import { cell, path } from "../../../utils/python/subscript.ts";

export function matches(nodes: Node[], ids: string[]) {
  return ids.length === nodes.length && ids.every((s, i) => !!s && id(nodes[i]) === s);
}

export function entry(expr: Node) {
  const [cost, ...rest] = parts(expr);
  if (!cost || !rest.length) return;
  const point = rest.length === 1 ? parts(rest[0]) : rest;
  if (point.length <= 2) return { cost, point };
}

export function heapName(test: Node): string {
  test = unwrap(test);
  if (test.type === "comparison_operator") {
    const [left, right] = children(test);
    if (![">", "!="].includes(op(test)) || right.text !== "0") return "";
    test = left;
  }
  if (test.type === "call" && id(field(test, "function")) === "len" && args(test).length === 1) {
    return id(args(test)[0]);
  }
  return id(test);
}

export interface Popped {
  cost: string;
  point: string[];
  line: number;
}

export interface Neighbors {
  graph: boolean;
  variables: string[];
  coordinates: Map<string, string>;
  line: number;
}

export function targetPoint(nodes: Node[], source: Popped, neighbors: Neighbors) {
  const point = nodes.map(id);
  if (!point.every(Boolean) || point.length !== source.point.length) return;
  if (neighbors.graph) {
    if (point.length === 1 && neighbors.variables.includes(point[0])) return point;
  } else if (point.length === 2 &&
      point.every((v, i) => neighbors.coordinates.get(v) === source.point[i])) return point;
}

export function coordinate(expr: Node, source: Popped, neighbors: Neighbors) {
  expr = unwrap(expr);
  if (expr.type !== "binary_operator" || !["+", "-"].includes(op(expr))) return;
  const base = id(field(expr, "left"));
  const delta = field(expr, "right");
  const offset = cell(delta)?.indices[0] ?? delta;
  if (source.point.includes(base) && neighbors.variables.includes(id(offset))) return base;
}

export function staleStore(test: Node, source: Popped) {
  test = unwrap(test);
  if (test.type !== "comparison_operator" || children(test).length !== 2) return;
  const [left, right] = children(test);
  const reversed = id(right) === source.cost;
  const ref = cell(reversed ? left : right);
  if (!ref || !matches(ref.indices, source.point) || (!reversed && id(left) !== source.cost)) return;
  if (op(test) === "!=" || op(test) === (reversed ? "<" : ">")) return ref.store;
}

// 候補距離の由来を保持し、比較・代入・再投入で同じ計算を使ったか照合する。
export interface Cost {
  base: string;
  weight: string;
  indices?: Node[];
  line: number;
}

export function costOf(node: Node, source: Popped, neighbors: Neighbors, costs: Map<string, Cost>) {
  const expr = unwrap(node);
  if (id(expr)) return costs.get(id(expr));
  if (expr.type !== "binary_operator" || op(expr) !== "+") return;
  const terms = children(expr);
  for (const i of [0, 1]) {
    const start = terms[i];
    const weight = terms[1-i];
    const distance = cell(start);
    if (id(start) !== source.cost && (!distance || !matches(distance.indices, source.point))) continue;
    const ref = cell(weight);
    const unit = weight.type === "integer" && weight.text === "1";
    if (!ref && !unit && !neighbors.variables.includes(id(weight))) continue;
    return {
      base: distance?.store ?? "", weight: ref?.store ?? (unit ? "1" : path(weight)),
      indices: ref?.indices, line: node.startPosition.row + 1,
    };
  }
}

export function validCost(cost: Cost, store: string, source: Popped, point: string[]) {
  if (cost.base && cost.base !== store) return false;
  if (cost.indices) {
    return cost.weight !== store && (matches(cost.indices, point) ||
      matches(cost.indices, [...source.point, ...point]));
  }
  return !point.includes(cost.weight);
}

export function sameCost(cost: Cost | undefined, expected: Cost) {
  return cost && cost.base === expected.base && cost.weight === expected.weight &&
    (cost.indices ?? []).map(id).join(",") === (expected.indices ?? []).map(id).join(",");
}
