import type { Node } from "web-tree-sitter";
import {
  args, children, field, isSequence, keyNames, sameExpression, unwrap,
} from "../../../utils/python/ast.ts";
import { queueMethod } from "../../../utils/python/queue.ts";
import { path } from "../../../utils/python/subscript.ts";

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

export interface AdjacencyRef {
  source: string;
  container: string;
}

// range(n) のような数値ループと、現在地を添字にした隣接リストを区別する。
export function adjacencyRef(node: Node): AdjacencyRef | undefined {
  const expr = unwrap(node);
  if (expr.type === "subscript") {
    const source = identifier(field(expr, "subscript"));
    if (source) return { source, container: path(field(expr, "value")) };
    return;
  }
  if (expr.type === "attribute" && field(expr, "attribute").text === "children") {
    const source = identifier(field(expr, "object"));
    if (source) return { source, container: "" };
    return;
  }
  if (expr.type === "call" && ["reversed", "sorted"].includes(field(expr, "function").text)) {
    const first = args(expr)[0];
    if (first) return adjacencyRef(first);
    return;
  }
  if (expr.type === "call" && queueMethod(expr).method === "get") {
    const first = args(expr)[0];
    const source = first ? identifier(first) : "";
    if (source) return { source, container: path(field(field(expr, "function"), "object")) };
  }
}

export function adjacencySource(node: Node): string {
  return adjacencyRef(node)?.source ?? "";
}

export function aliasName(node: Node): string {
  const expr = unwrap(node);
  if (expr.type === "identifier") return expr.text;
  if (expr.type === "call" && ["reversed", "sorted"].includes(field(expr, "function").text)) {
    const first = args(expr)[0];
    if (first) return aliasName(first);
  }
  return "";
}

export function isRangeCall(node: Node): boolean {
  const expr = unwrap(node);
  return expr.type === "call" && identifier(field(expr, "function")) === "range" && args(expr).length >= 1;
}

// 式の値として参照している変数名を集める（関数名や属性名、文字列は除く）。
export function valueRefs(root: Node): Set<string> {
  const refs = new Set<string>();
  const pending = [root];
  while (pending.length) {
    const node = unwrap(pending.pop()!);
    if (["function_definition", "class_definition", "lambda", "string"].includes(node.type)) continue;
    if (node.type === "identifier") {
      refs.add(node.text);
      continue;
    }
    if (node.type === "call") {
      const fn = unwrap(field(node, "function"));
      if (fn.type === "attribute") pending.push(field(fn, "object"));
      pending.push(...args(node));
      continue;
    }
    if (node.type === "attribute") {
      pending.push(field(node, "object"));
      continue;
    }
    pending.push(...children(node));
  }
  return refs;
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
  if (!isSequence(node)) return false;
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
  expr?: Node;
  exprRefs?: string[];
  line: number;
  position: number;
  symbol?: string;
  equal?: boolean;
}

// int(val) や tuple(path) のように式でキーを作る set 訪問管理を安全に表現する。
export function setKey(node: Node): { key: string[]; expr?: Node; exprRefs?: string[] } {
  const value = unwrap(node);
  if (value.type === "list") return { key: [] };
  const ids = keyNames(value);
  if (ids.length) return { key: ids };
  if (value.type === "call") {
    const refs = [...valueRefs(value)];
    if (refs.length) return { key: [], expr: value, exprRefs: refs };
  }
  return { key: [] };
}

export function sameVisitKey(a: Visit, b: Visit): boolean {
  if (a.key.length && b.key.length) {
    return a.key.length === b.key.length && a.key.every((name, i) => name === b.key[i]);
  }
  return !!a.expr && !!b.expr && sameExpression(a.expr, b.expr);
}

export function flag(node: Node): Visit | undefined {
  let base = unwrap(node);
  const key: string[] = [];
  const shape: number[] = [];
  while (base.type === "subscript") {
    if (shape.length === 2) return;
    const [, ...indices] = children(base);
    const groups = indices.map(keyNames);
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

export interface MatrixEdge {
  store: string;
  indices: [string, string];
  line: number;
}

export interface Conditions {
  unvisited: Visit[];
  excluded: { left: string; right: string; line: number }[];
  ordered: { left: string; right: string; line: number }[];
  matrixEdges: MatrixEdge[];
}

function isSentinel(node: Node): boolean {
  const value = unwrap(node);
  if (["0", "-1", "None", "False"].includes(value.text)) return true;
  if (value.type === "identifier" || value.type === "attribute") return true;
  if (value.type === "call" && identifier(field(value, "function")) === "float") return true;
  return false;
}

function matrixEdgeFromComparison(left: Node, right: Node, op: string, truth: boolean, line: number): MatrixEdge | undefined {
  const leftCell = flag(left);
  const rightCell = !leftCell ? flag(right) : undefined;
  const target = leftCell ?? rightCell;
  if (!target || target.key.length !== 2 || target.key[0] === target.key[1]) return;
  const other = unwrap(leftCell ? right : left);
  const flip: Record<string, string> = { "<": ">", ">": "<", "<=": ">=", ">=": "<=" };
  const dirOp = leftCell ? op : (flip[op] ?? op);

  const positive =
    (dirOp === "!=" && ["0", "-1", "False", "None"].includes(other.text)) ||
    (dirOp === "is not" && ["False", "None"].includes(other.text)) ||
    (dirOp === "==" && ["1", "True"].includes(other.text)) ||
    (dirOp === "is" && other.text === "True") ||
    (dirOp === ">" && other.text === "0") ||
    (dirOp === ">=" && other.text === "1") ||
    ((dirOp === "!=" || dirOp === "<") && isSentinel(other) && !["0", "1", "True", "False"].includes(other.text));

  const negative =
    (dirOp === "==" && ["0", "-1", "False", "None"].includes(other.text)) ||
    (dirOp === "is" && ["False", "None"].includes(other.text)) ||
    (dirOp === "<=" && other.text === "0") ||
    ((dirOp === "==" || dirOp === ">=") && isSentinel(other) && !["0", "1", "True", "False"].includes(other.text));

  if ((truth && positive) || (!truth && negative)) {
    return { store: target.store, indices: [target.key[0], target.key[1]], line };
  }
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
  if (test.type === "subscript") {
    const visit = flag(test);
    if (!visit) return;
    if (!truth) state.unvisited.push(visit);
    else if (visit.key.length === 2 && visit.key[0] !== visit.key[1]) {
      state.matrixEdges.push({ store: visit.store, indices: [visit.key[0], visit.key[1]], line });
    }
    return;
  }
  if (test.type !== "comparison_operator") return;
  const operands = children(test);
  if (operands.length !== 2) return;
  const [left, right] = operands;
  const op = field(test, "operators").type;
  if (op === (truth ? "not in" : "in") && identifier(right)) {
    const key = setKey(left);
    if (key.key.length || key.expr) {
      state.unvisited.push({
        store: right.text, shape: "set", ...key, line, position: test.startIndex,
      });
    }
  }
  if (op === (truth ? "!=" : "==") && identifier(left) && identifier(right)) {
    state.excluded.push({ left: left.text, right: right.text, line });
  }
  if (((truth && ["<", ">"].includes(op)) || (!truth && ["<=", ">="].includes(op))) &&
      identifier(left) && identifier(right)) {
    state.ordered.push({ left: left.text, right: right.text, line });
  }
  const edge = matrixEdgeFromComparison(left, right, op, truth, line);
  if (edge) state.matrixEdges.push(edge);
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
