import type { Node } from "web-tree-sitter";
import type { DetectionResult, Detector } from "../../../core/types.ts";
import { args, children, field, names, sameExpression, unwrap } from "../../../utils/python/ast.ts";
import { queueMethod } from "../../../utils/python/queue.ts";
import { assignment, id, importedCall, line, op, scanPython, type Imports } from "../../../utils/python/scan.ts";
import { cell, path, type Cell } from "../../../utils/python/subscript.ts";

type PrefixSum = DetectionResult<"Prefix Sum", {
  accumulate?: number; loop?: number; update?: number; secondAxis?: number; query?: number;
}>;
type Term = { value: Node; sign: number };

// 包除原理の符号を残す。関係のない長大な加減算は追跡しない。
function terms(node: Node, sign = 1, depth = 0): Term[] {
  const value = unwrap(node);
  if (depth >= 4 || value.type !== "binary_operator" || !["+", "-"].includes(op(value))) {
    return [{ value, sign }];
  }
  return [
    ...terms(field(value, "left"), sign, depth + 1),
    ...terms(field(value, "right"), op(value) === "+" ? sign : -sign, depth + 1),
  ];
}

function offset(index: Node, variable: string) {
  if (id(index) === variable) return 0;
  if (index.type !== "binary_operator") return;
  const left = field(index, "left");
  const right = field(index, "right");
  if (id(left) !== variable || right.text !== "1") return;
  if (op(index) === "+") return 1;
  if (op(index) === "-") return -1;
}

function loops(node: Node) {
  const variables: string[] = [];
  let loop: Node | undefined;
  for (let p = node.parent; p && p.type !== "function_definition"; p = p.parent) {
    if (p.type !== "for_statement") continue;
    loop ??= p;
    variables.push(...names(field(p, "left")));
    if (variables.length >= 2) break;
  }
  return { variables, loop };
}

function sourceValue(node: Node, variables: string[]) {
  const input = cell(node);
  return variables.includes(id(node)) || (input && input.indices.every(index =>
    variables.some(variable => offset(index, variable) !== undefined)));
}

// 基準位置からのずれで、1次元の直前要素と2次元の上・左・左上を区別する。
function recurrence(target: Cell, value: Node, variables: string[], inplace: boolean) {
  const axes = target.indices.map(index => variables.find(v => offset(index, v) !== undefined));
  if (axes.some(axis => !axis) || new Set(axes).size !== axes.length) return;
  const offsets = target.indices.map((index, i) => offset(index, axes[i]!)!);
  const history: string[] = [];
  let inputs = inplace ? 1 : 0;
  for (const { value: term, sign } of terms(value)) {
    const ref = cell(term);
    if (ref?.store !== target.store) {
      if (sign !== 1 || !sourceValue(term, variables)) return;
      inputs++;
      continue;
    }
    if (ref.indices.length !== axes.length) return;
    const delta = ref.indices.map((index, i) => offsets[i] - (offset(index, axes[i]!) ?? NaN));
    if (delta.every(d => d === 0) && sign === 1) inputs++;
    else history.push((sign < 0 ? "-" : "") + delta.join(","));
  }
  if (inputs !== 1) return;
  if (axes.length === 1 && history.join() === "1") return "one";
  if (history.sort().join("|") === "-1,1|0,1|1,0") return "two";
  if (inplace && history.length === 1 && ["0,1", "1,0"].includes(history[0])) return history[0];
}

function queryStore(node: Node) {
  const items = terms(node);
  if (items.length !== 2 && items.length !== 4) return;
  const refs = items.map(t => cell(t.value));
  const first = refs[0];
  if (!first || !refs.every(c => c?.store === first.store && c.indices.length === first.indices.length)) return;
  if (items.length === 2 && first.indices.length === 1 && items[1].sign === -1 &&
      first.indices[0].text !== refs[1]!.indices[0].text) return first.store;
  if (items.length !== 4 || first.indices.length !== 2) return;
  const corners = refs.map(r => r!.indices.map(n => n.text));
  // 長方形の4隅がすべて異なり、各行・列で符号が相殺される。
  if (new Set(corners.map(c => JSON.stringify(c))).size !== 4) return;
  for (const axis of [0, 1]) {
    const sums = new Map<string, number>();
    corners.forEach((c, i) => sums.set(c[axis], (sums.get(c[axis]) ?? 0) + items[i].sign));
    if (sums.size !== 2 || [...sums.values()].some(Boolean)) return;
  }
  return first.store;
}

function isAccumulate(node: Node, imports: Imports) {
  if (importedCall(node, imports) !== "itertools.accumulate") return false;
  const values = args(node);
  if (!values.length || values[0].type === "keyword_argument") return false;
  return values.slice(1).every(n => {
    if (n.type === "keyword_argument" && field(n, "name").text === "initial") return true;
    const fn = n.type === "keyword_argument" ? field(n, "value") : n;
    const [base, ...rest] = path(fn).split(".");
    return fn.type === "none" || [imports.get(base), ...rest].join(".") === "operator.add";
  });
}

function addsSameTerm(stmt: Node, running: string, input: Node): boolean {
  if (stmt.type === "augmented_assignment") {
    return id(field(stmt, "left")) === running && op(stmt) === "+=" &&
      sameExpression(field(stmt, "right"), input);
  }
  const pair = assignment(stmt);
  if (!pair || id(pair.left) !== running) return false;
  const parts = terms(pair.right);
  return parts.length === 2 && parts.every(t => t.sign === 1) && parts.some((t, i) =>
    id(t.value) === running && sameExpression(parts[1 - i].value, input));
}

function appendSource(node: Node, store: string, variables: string[]) {
  const values = args(node);
  if (values.length !== 1) return false;
  const statement = node.parent;
  const pair = terms(values[0]);
  if (pair.length === 2 && pair.every(t => t.sign === 1)) {
    const fromPrev = pair.some(({ value }, i) => {
      const prev = cell(value);
      return prev?.store === store && prev.indices[0].text === "-1" && sourceValue(pair[1-i].value, variables);
    });
    if (fromPrev) return true;
    // A.append(B[i] + s) / A.append(s + B[i]) の直後に s += B[i] で同じ入力項を加算する形。
    if (statement?.type !== "expression_statement") return false;
    return pair.some(({ value }, i) => {
      const running = id(value);
      const input = pair[1 - i].value;
      if (!running || running === store || variables.includes(running) || !sourceValue(input, variables)) {
        return false;
      }
      for (let next = statement.nextNamedSibling; next; next = next.nextNamedSibling) {
        if (next.type === "comment") continue;
        if (next.type !== "expression_statement") break;
        const stmt = children(next)[0];
        if (!["assignment", "augmented_assignment"].includes(stmt.type)) continue;
        if (id(field(stmt, "left")) !== running) continue;
        return addsSameTerm(stmt, running, input);
      }
      return false;
    });
  }
  // running += x の後で各時点の値を保存する場合だけ、単純合計と区別できる。
  if (!id(values[0]) || statement?.type !== "expression_statement") return false;
  for (let prev = statement.previousNamedSibling; prev; prev = prev.previousNamedSibling) {
    if (prev.type === "comment") continue;
    if (prev.type !== "expression_statement") break;
    const stmt = children(prev)[0];
    if (!["assignment", "augmented_assignment"].includes(stmt.type)) continue;
    if (id(field(stmt, "left")) !== id(values[0])) continue;
    if (stmt.type === "augmented_assignment") {
      return op(stmt) === "+=" && sourceValue(field(stmt, "right"), variables);
    }
    const assign = assignment(stmt);
    if (!assign) return false;
    const parts = terms(assign.right);
    return parts.length === 2 && parts.every(t => t.sign === 1) && parts.some((t, i) =>
      id(t.value) === id(values[0]) && sourceValue(parts[1 - i].value, variables));
  }
  return false;
}

function enclosingBlock(node: Node): Node | undefined {
  for (let p = node.parent; p; p = p.parent) {
    if (p.type === "block" || p.type === "module") return p;
  }
}

function isWithinBlock(node: Node, block: Node): boolean {
  for (let p = node.parent; p; p = p.parent) {
    if (p.id === block.id) return true;
  }
  return false;
}

export function detectPrefixSum(root: Node): PrefixSum[] {
  const results: PrefixSum[] = [];
  const stores = new Map<number, Map<string, PrefixSum>>();
  const partial = new Map<string, { axis: string; loop: number; update: number }>();
  const pendingQueries = new Map<number, Map<string, { store: string; index: Node; block: Node }>>();
  scanPython(root, (node, scope, imports) => {
    if (!["assignment", "augmented_assignment", "call", "binary_operator"].includes(node.type)) return;
    const active = stores.get(scope.id) ?? new Map<string, PrefixSum>();
    stores.set(scope.id, active);
    const pending = pendingQueries.get(scope.id) ?? new Map<string, { store: string; index: Node; block: Node }>();
    pendingQueries.set(scope.id, pending);
    function add(store: string, result: PrefixSum) {
      results.push(result);
      if (store) active.set(store, result);
    }
    function recordQuery(store: string, at: number) {
      const found = active.get(store);
      if (found && !found.evidence.query) {
        found.evidence.query = at;
        found.confidence = "high";
      }
    }

    if (node.type === "binary_operator") {
      if (!active.size || !["+", "-"].includes(op(node))) return;
      const store = queryStore(node);
      if (store) recordQuery(store, line(node));
      return;
    }
    if (node.type === "call") {
      if (isAccumulate(node, imports)) {
        let outer = node;
        let kind = "";
        if (node.parent?.type === "argument_list" && node.parent.parent?.type === "call" &&
            ["list", "tuple"].includes(field(node.parent.parent, "function").text)) {
          outer = node.parent.parent;
          kind = field(outer, "function").text;
        }
        const padded = outer.parent;
        if (padded?.type === "binary_operator" && op(padded) === "+" &&
            field(padded, "right").id === outer.id) {
          const head = field(padded, "left");
          // リストとタプルは連結できないため、[0] + list(...) と (0,) + tuple(...) だけを認める。
          if (head.type === kind && children(head).length === 1 && children(head)[0].text === "0") {
            outer = padded;
          }
        }
        const store = outer.parent?.type === "assignment" ? path(field(outer.parent, "left")) : "";
        add(store, { algorithm: "Prefix Sum", confidence: "high", evidence: { accumulate: line(node) } });
      } else {
        const { method, receiver } = queueMethod(node);
        if (method !== "append" || !receiver) return;
        const { variables, loop } = loops(node);
        if (loop && appendSource(node, receiver, variables)) {
          add(receiver, { algorithm: "Prefix Sum", confidence: "medium",
            evidence: { loop: line(loop), update: line(node) } });
        }
      }
      return;
    }

    const pair = assignment(node);
    const inplace = node.type === "augmented_assignment" && op(node) === "+=";
    const left = field(node, "left");
    const target = cell(left);
    if (!target) {
      const name = path(left);
      if (pair) {
        // total = A[r] の後で total = total - A[l - 1] とする複数文の区間和を認識する。
        const existing = name ? pending.get(name) : undefined;
        if (existing && isWithinBlock(node, existing.block)) {
          const parts = terms(pair.right);
          if (parts.length === 2 && parts[0].sign === 1 && parts[1].sign === -1 && id(parts[0].value) === name) {
            const sub = cell(parts[1].value);
            if (sub && sub.store === existing.store && sub.indices.length === 1 &&
                !sameExpression(existing.index, sub.indices[0])) {
              recordQuery(existing.store, line(node));
            }
          }
        }
        if (name) {
          active.delete(name);
          partial.delete(scope.id + ":" + name);
          for (const [varName, entry] of pending) {
            if (entry.store === name) pending.delete(varName);
          }
          const ref = cell(pair.right);
          const block = enclosingBlock(node);
          if (ref && block && ref.indices.length === 1 && active.has(ref.store)) {
            pending.set(name, { store: ref.store, index: ref.indices[0], block });
          } else {
            pending.delete(name);
          }
        }
      } else if (node.type === "augmented_assignment" && name) {
        // total = A[r]; if l >= 1: total -= A[l - 1] の形を認識する。
        const existing = pending.get(name);
        if (existing && isWithinBlock(node, existing.block) && op(node) === "-=") {
          const sub = cell(field(node, "right"));
          if (sub && sub.store === existing.store && sub.indices.length === 1 &&
              !sameExpression(existing.index, sub.indices[0])) {
            recordQuery(existing.store, line(node));
          }
        }
        pending.delete(name);
      }
      return;
    }
    if (!pair && !inplace) return;
    const { variables, loop } = loops(node);
    if (!loop) return;
    const kind = recurrence(target, field(node, "right"), variables, inplace);
    if (!kind) return;
    const evidence = { loop: line(loop), update: line(node) };
    if (kind === "one" || kind === "two") {
      add(target.store, { algorithm: "Prefix Sum", confidence: kind === "one" ? "medium" : "high", evidence });
    } else {
      const key = scope.id + ":" + target.store;
      const other = partial.get(key);
      if (other && other.axis !== kind) {
        add(target.store, { algorithm: "Prefix Sum", confidence: "high",
          evidence: { loop: other.loop, update: other.update, secondAxis: line(node) } });
        partial.delete(key);
      } else partial.set(key, { axis: kind, ...evidence });
    }
  });
  return results;
}

export const prefixSumDetector = {
  id: "prefix-sum", language: "python", displayName: "Prefix Sum", detect: detectPrefixSum,
} as const satisfies Detector<PrefixSum>;
