import type { Node } from "web-tree-sitter";
import type { DetectionResult, Detector } from "../../../core/types.ts";
import { args, children, field, unwrap } from "../../../utils/python/ast.ts";
import { assignment, id, importedCall, line, op, scanPython, statements, within } from "../../../utils/python/scan.ts";

type BinarySearch = DetectionResult<"Binary Search", {
  bisect?: number; while?: number; midpoint?: number; decision?: number;
  firstBound?: number; secondBound?: number;
}>;

function operands(expr: Node): [Node, Node] {
  return [unwrap(field(expr, "left")), unwrap(field(expr, "right"))];
}

function midpoint(expr: Node): string[] | undefined {
  if (expr.type !== "binary_operator") return;
  const [left, right] = operands(expr);
  if (op(expr) === "+") {
    // 桁あふれを避ける low + (high - low) // 2 の形。
    if (op(right) !== "//" || !id(left)) return;
    const [diff, divisor] = operands(right);
    if (op(diff) !== "-" || diff.type !== "binary_operator" || divisor.text !== "2") return;
    const [upper, lower] = operands(diff);
    if (id(lower) === id(left)) return [id(left), id(upper)];
    return;
  }
  const halves = ["//", "/"].includes(op(expr)) && ["2", "2.0"].includes(right.text);
  if (!halves && !(op(expr) === ">>" && right.text === "1")) return;
  if (left.type !== "binary_operator" || op(left) !== "+") return;
  let [a, b] = operands(left);
  if (b.text === "1" && a.type === "binary_operator" && op(a) === "+") [a, b] = operands(a);
  return [id(a), id(b)];
}

function usesBoth(condition: Node, bounds: string[]) {
  if (condition.type !== "comparison_operator") return false;
  const used = new Set<string>();
  for (const n of within(condition)) {
    if (n.type === "identifier") used.add(n.text);
  }
  return bounds.every(name => used.has(name));
}

function decision(test: Node, mid: string) {
  const nodes = [...within(test)];
  const usesMid = (expr: Node) => [...within(expr)].some(n => n.type === "identifier" && n.text === mid);
  if (nodes.some(n => n.type === "call" && args(n).some(usesMid))) return "high";
  if (!nodes.some(n => n.type === "comparison_operator" && ["<", ">", "<=", ">="].includes(op(n)))) return;
  if (nodes.some(n => n.type === "subscript" && usesMid(field(n, "subscript")))) return "high";
  if (usesMid(test) && !nodes.some(n => op(n) === "%")) return "medium";
}

function boundUpdate(body: Node, bounds: string[], mid: string) {
  for (const node of statements(body)) {
    const pair = assignment(node);
    if (!pair) continue;
    const name = id(pair.left);
    if (name === mid) return;
    if (!bounds.includes(name)) continue;
    const value = pair.right;
    if (id(value) === mid) return { name, line: line(node) };
    if (value.type === "binary_operator" && ["+", "-"].includes(op(value))) {
      const [base, offset] = operands(value);
      if (id(base) === mid && offset.text === "1") return { name, line: line(node) };
    }
    return;
  }
}

function loop(node: Node): BinarySearch | undefined {
  const condition = unwrap(field(node, "condition"));
  let candidate: { mid: string; bounds: string[]; line: number } | undefined;
  for (const stmt of statements(field(node, "body"))) {
    const pair = assignment(stmt);
    if (pair) {
      const mid = id(pair.left);
      const bounds = midpoint(pair.right);
      if (candidate && [candidate.mid, ...candidate.bounds].includes(mid)) candidate = undefined;
      if (mid && bounds?.every(Boolean) && new Set([...bounds, mid]).size === 3 && usesBoth(condition, bounds)) {
        candidate = { mid, bounds, line: line(stmt) };
      }
    }
    if (!candidate || stmt.type !== "if_statement") continue;
    const { mid, bounds } = candidate;
    // 一致時に break する三分岐でも、残る二つの経路で異なる端を動かす必要がある。
    const branches = [stmt, ...children(stmt).filter(n => ["elif_clause", "else_clause"].includes(n.type))];
    let first: ReturnType<typeof boundUpdate>;
    let decisionLine = line(stmt);
    let confidence: BinarySearch["confidence"] | undefined;
    for (const branch of branches) {
      const test = branch.childForFieldName("condition");
      if (test) {
        confidence = decision(test, mid);
        if (!confidence) continue;
        if (!first) decisionLine = line(test);
      }
      if (!confidence) continue;
      const update = boundUpdate(field(branch, test ? "consequence" : "body"), bounds, mid);
      if (!update) continue;
      if (first && first.name !== update.name) {
        return { algorithm: "Binary Search", confidence, evidence: {
          while: line(node), midpoint: candidate.line, decision: decisionLine,
          firstBound: first.line, secondBound: update.line,
        } };
      }
      first = update;
    }
  }
}

export function detectBinarySearch(root: Node): BinarySearch[] {
  const results: BinarySearch[] = [];
  scanPython(root, (node, _, imports) => {
    if (node.type === "while_statement") {
      const result = loop(node);
      if (result) results.push(result);
    } else if (node.type === "call") {
      const fn = importedCall(node, imports);
      if ((fn === "bisect.bisect_left" || fn === "bisect.bisect_right" || fn === "bisect.bisect")
          && args(node).length >= 2) {
        results.push({ algorithm: "Binary Search", confidence: "high", evidence: { bisect: line(node) } });
      }
    }
  });
  return results;
}

export const binarySearchDetector = {
  id: "binary-search", language: "python", displayName: "Binary Search", detect: detectBinarySearch,
} as const satisfies Detector<BinarySearch>;
