import type { Node } from "web-tree-sitter";
import { args, children, field, names, unwrap } from "../../../utils/python/ast.ts";
import { queueMethod } from "../../../utils/python/queue.ts";

export function identifier(node: Node): string {
  const value = unwrap(node);
  return value.type === "identifier" ? value.text : "";
}

export function parameters(fn: Node): string[] {
  return children(field(fn, "parameters")).map(param => {
    if (param.type === "typed_parameter") return identifier(children(param)[0]);
    return identifier(param.childForFieldName("name") ?? param);
  });
}

export function stackCondition(node: Node): string {
  let test = unwrap(node);
  if (test.type === "comparison_operator") {
    const operands = children(test);
    if (operands.length !== 2 || operands[1].text !== "0" ||
        ![">", "!="].includes(field(test, "operators").type)) return "";
    test = operands[0];
    if (test.type !== "call") return "";
  }
  if (test.type === "call" && field(test, "function").text === "len" && args(test).length === 1) {
    return identifier(args(test)[0]);
  }
  return identifier(test);
}

// range(n) のような数値ループと、現在地を添字にした隣接リストを区別する。
export function adjacencySource(node: Node): string {
  const expr = unwrap(node);
  if (expr.type === "subscript") return identifier(field(expr, "subscript"));
  if (expr.type === "attribute" && field(expr, "attribute").text === "children") {
    return identifier(field(expr, "object"));
  }
  if (expr.type === "call" && ["reversed", "sorted"].includes(field(expr, "function").text)) {
    const first = args(expr)[0];
    if (first) return adjacencySource(first);
  }
  if (expr.type === "call" && queueMethod(expr).method === "get") {
    const first = args(expr)[0];
    if (first) return identifier(first);
  }
  return "";
}

function isOffset(node: Node, directions: string[]) {
  const expr = unwrap(node);
  const variable = expr.type === "subscript" ? field(expr, "subscript") : expr;
  return directions.includes(identifier(variable));
}

// y + dy や y + dy[k] で現在座標と方向ループの変数が両方使われた場合だけ対応付ける。
export function coordinateSource(node: Node, current: string[], directions: string[]): string {
  const expr = unwrap(node);
  if (expr.type !== "binary_operator") return "";
  const op = field(expr, "operator").type;
  const left = field(expr, "left");
  const right = field(expr, "right");
  if (op === "+" && isOffset(left, directions) && current.includes(identifier(right))) return identifier(right);
  if (["+", "-"].includes(op) && current.includes(identifier(left)) && isOffset(right, directions)) {
    return identifier(left);
  }
  return "";
}

export function unitStep(values: Node[], current: string[]): string | undefined {
  if (current.length !== 2 || values.length !== 2) return;
  for (const i of [0, 1]) {
    const value = unwrap(values[i]);
    if (identifier(values[1 - i]) !== current[1 - i] || value.type !== "binary_operator") continue;
    const op = field(value, "operator").type;
    if ((op === "+" || op === "-") && identifier(field(value, "left")) === current[i] &&
        field(value, "right").text === "1") return i + op;
  }
}

export function fourNeighbors(node: Node, current: string[]): boolean {
  if (node.type !== "list" && node.type !== "tuple") return false;
  const pairs = children(node);
  if (pairs.length !== 4) return false;
  const steps = pairs.map(pair => unitStep(children(pair), current));
  return !steps.includes(undefined) && new Set(steps).size === 4;
}

// 盤面の塗り替えに使われる単純な 1 文字だけを比較する。式展開は行わない。
export function symbol(node: Node): string | undefined {
  if (node.type !== "string") return;
  const content = children(node)[1];
  if (content?.type === "string_content" && content.text.length === 1) return content.text;
}

export interface Visit {
  store: string;
  shape: string;
  key: string[];
  line: number;
  position: number;
  symbol?: string;
  equal?: boolean;
}

export function flag(node: Node): Visit | undefined {
  let base = unwrap(node);
  const key: string[] = [];
  const shape: number[] = [];
  while (base.type === "subscript") {
    if (shape.length === 2) return;
    const [, ...indices] = children(base);
    const groups = indices.map(names);
    if (!groups.length || groups.some(group => !group.length)) return;
    const ids = groups.flat();
    key.unshift(...ids);
    shape.unshift(ids.length);
    base = field(base, "value");
  }
  if (key.length && identifier(base)) {
    return {
      store: base.text, shape: shape.join(","), key,
      line: node.startPosition.row + 1, position: node.startIndex,
    };
  }
}

export interface Conditions {
  unvisited: Visit[];
  excluded: { left: string; right: string; line: number }[];
}

// if A and B の内部と if A or B: continue の後は、各項の真偽を個別に利用できる。
export function addConditions(state: Conditions, node: Node, truth: boolean) {
  const test = unwrap(node);
  const line = test.startPosition.row + 1;
  if (test.type === "boolean_operator") {
    if (field(test, "operator").type === (truth ? "and" : "or")) {
      for (const child of children(test)) addConditions(state, child, truth);
    }
    return;
  }
  if (test.type === "not_operator") {
    addConditions(state, field(test, "argument"), !truth);
    return;
  }
  if (!truth && test.type === "subscript") {
    const visit = flag(test);
    if (visit) state.unvisited.push(visit);
    return;
  }
  if (test.type !== "comparison_operator") return;
  const operands = children(test);
  if (operands.length !== 2) return;
  const [left, right] = operands;
  const op = field(test, "operators").type;
  if (op === (truth ? "not in" : "in") && identifier(right)) {
    state.unvisited.push({
      store: right.text, shape: "set", key: names(left), line, position: test.startIndex,
    });
  }
  if (op === (truth ? "!=" : "==") && identifier(left) && identifier(right)) {
    state.excluded.push({ left: left.text, right: right.text, line });
  }
  const equal = op === (truth ? "==" : "!=") || op === (truth ? "is" : "is not");
  const unequal = op === (truth ? "!=" : "==") || op === (truth ? "is not" : "is");
  const tile = symbol(right);
  if (tile && (equal || unequal)) {
    const visit = flag(left);
    if (visit?.key.length === 2) state.unvisited.push({ ...visit, symbol: tile, equal });
  }
  if ((equal && ["False", "0"].includes(right.text)) ||
      (unequal && ["True", "1"].includes(right.text))) {
    const visit = flag(left);
    if (visit) state.unvisited.push(visit);
  }
}
