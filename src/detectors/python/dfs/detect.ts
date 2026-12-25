import type { Node } from "web-tree-sitter";
import type { DetectionResult } from "../../../core/types.ts";
import { args, children, field, names, parts, unwrap } from "../../../utils/python/ast.ts";
import { isDequeCall, queueMethod } from "../../../utils/python/queue.ts";
import { callsWithin } from "../../../utils/python/scan.ts";
import {
  addConditions, adjacencyRef, adjacencySource, aliasName, coordinateSource, flag, fourNeighbors,
  identifier, isRangeCall, parameters, sameVisitKey, setKey, stackCondition, symbol, unitStep,
  valueRefs, type AdjacencyRef, type Conditions, type Visit,
} from "./expressions.ts";

export type DfsDetection = DetectionResult<"DFS", {
  neighbors: number;
  function?: number;
  recurse?: number;
  stack?: number;
  while?: number;
  pop?: number;
  append?: number;
  extend?: number;
  unvisited?: number;
  mark?: number;
  parent?: number;
  edge?: number;
  order?: number;
  baseCase?: number;
  collect?: number;
}>;

interface Search {
  name: string;
  start: number;
  stack?: number;
  invalid?: boolean;
  result?: DfsDetection;
}

interface Expansion {
  line: number;
  source: string;
  rangeLoop: boolean;
  variables: string[];
  coordinates: Map<string, string>;
  derived: Map<string, string>;
  conditional: boolean;
}

interface State extends Conditions {
  stacks: Map<string, number>;
  aliases: Map<string, AdjacencyRef>;
  search?: Search;
  current: string[];
  pop?: number;
  expansion?: Expansion;
  marks: Visit[];
  steps: Map<string, number>;
  baseCase?: number;
  collect?: number;
  pending?: { values: Node[]; line: number };
}

function start(search?: Search, current: string[] = []): State {
  return {
    stacks: new Map(), aliases: new Map(), search, current,
    marks: [], unvisited: [], excluded: [], ordered: [], matrixEdges: [], steps: new Map(),
  };
}

// 探索の結果だけを分岐間で共有する。別の経路の訪問記録と遷移は組み合わせない。
function branch(state: State): State {
  const { expansion } = state;
  return {
    ...state,
    stacks: new Map(state.stacks),
    aliases: new Map(state.aliases),
    steps: new Map(state.steps),
    marks: [...state.marks],
    unvisited: [...state.unvisited],
    excluded: [...state.excluded],
    ordered: [...state.ordered],
    matrixEdges: [...state.matrixEdges],
    expansion: expansion && {
      ...expansion,
      coordinates: new Map(expansion.coordinates),
      derived: new Map(expansion.derived),
    },
  };
}

function same(a: string[], b: string[]) {
  return a.length === b.length && a.every((name, i) => name === b[i]);
}

function visitation(state: State, current: string[], next: string[], excludeStore?: string) {
  for (const guard of state.unvisited) {
    if (excludeStore && guard.store === excludeStore) continue;
    // 関数入口や pop 直後で現在地を調べる方式と、隣接先を先に調べる方式がある。
    const matchesKey = guard.expr
      ? !!guard.exprRefs?.some(ref => current.includes(ref) || next.includes(ref))
      : same(guard.key, current) || same(guard.key, next);
    if (!matchesKey) continue;
    const mark = state.marks.find(item => {
      if (item.store !== guard.store || item.shape !== guard.shape) return false;
      // 塗り替え後は、元の「通行可能」条件が偽にならなければ訪問管理にならない。
      if (guard.symbol) {
        if (!item.symbol || (item.symbol === guard.symbol) === guard.equal) return false;
      } else if (item.symbol) return false;
      if (sameVisitKey(item, guard)) return item.position > guard.position;
      return !guard.expr && !item.expr && same(guard.key, next) && same(item.key, current);
    });
    if (mark) return { unvisited: guard.line, mark: mark.line };
  }
}

function parentCheck(state: State, source: string, child: string, values: string[]) {
  for (const { left, right, line } of state.excluded) {
    const parent = left === child ? right : right === child ? left : "";
    const index = state.current.indexOf(parent);
    // 親を除外し、次の呼び出しの同じ引数位置に現在地を渡していることを確認する。
    if (parent && parent !== source && index >= 0 && values[index] === source) {
      return { parent: line };
    }
  }
}

function orderCheck(state: State, source: string, variables: string[], values: string[]) {
  for (const { left, right, line } of state.ordered) {
    const param = variables.includes(left) ? right : variables.includes(right) ? left : "";
    const index = state.current.indexOf(param);
    if (param && param !== source && index >= 0 && variables.includes(values[index])) {
      return { order: line };
    }
  }
}

function stateTransitionParam(state: State, values: Node[]): { param: string; nextId: string } | undefined {
  const { current, expansion } = state;
  if (!expansion) return;
  for (let i = 0; i < current.length && i < values.length; i++) {
    const param = current[i];
    if (!param) continue;
    const arg = unwrap(values[i]);
    const argId = identifier(arg);
    if (argId) {
      if (expansion.derived.get(argId) === param) return { param, nextId: argId };
      continue;
    }
    const refs = valueRefs(arg);
    if (refs.has(param) && expansion.variables.some(v => refs.has(v))) {
      return { param, nextId: "" };
    }
  }
}

function transition(state: State, values: Node[], line: number) {
  const { search, current, expansion, pop } = state;
  if (!search || !current.length || search.invalid || search.result?.confidence === "high") return;
  if (search.stack && (!pop || values.length !== current.length)) return;
  const passed = values.map(identifier);
  let neighbors: number;
  let confidence: "high" | "medium" = "high";
  let proof: {
    parent?: number;
    unvisited?: number;
    mark?: number;
    edge?: number;
    order?: number;
    baseCase?: number;
    collect?: number;
  } | undefined;

  if (expansion?.source) {
    const source = expansion.source;
    const child = passed[current.indexOf(source)];
    if (!child || !expansion.variables.includes(child)) return;
    neighbors = expansion.line;
    proof = parentCheck(state, source, child, passed) ?? visitation(state, [source], [child]);
    if (!proof) {
      const ordered = !state.unvisited.length && !state.marks.length
        ? orderCheck(state, source, expansion.variables, passed) : undefined;
      if (ordered) {
        proof = ordered;
        confidence = "medium";
      } else {
        // 訪問管理が不要な根付き木では、無条件に子へ進む形だけを medium とする。
        if (expansion.conditional || state.unvisited.length || state.marks.length) return;
        confidence = "medium";
      }
    }
  } else if (expansion) {
    const next = passed.slice(0, 2);
    const gridMatch = next.length === 2 && current.length >= 2 &&
      next.every((id, i) => id && expansion.coordinates.get(id) === current[i]);
    if (gridMatch) {
      neighbors = expansion.line;
      proof = visitation(state, current.slice(0, 2), next);
      if (!proof) return;
    } else if (expansion.rangeLoop && expansion.variables.length === 1) {
      const child = expansion.variables[0];
      const matrixEdge = state.matrixEdges.find(({ indices: [a, b] }) => {
        const src = a === child ? b : b === child ? a : "";
        const idx = current.indexOf(src);
        return idx >= 0 && passed[idx] === child;
      });
      if (matrixEdge) {
        const src = matrixEdge.indices[0] === child ? matrixEdge.indices[1] : matrixEdge.indices[0];
        const baseProof = parentCheck(state, src, child, passed)
          ?? visitation(state, [src], [child], matrixEdge.store);
        if (!baseProof) return;
        neighbors = expansion.line;
        proof = { ...baseProof, edge: matrixEdge.line };
      } else if (!search.stack) {
        const moved = stateTransitionParam(state, values);
        if (!moved) return;
        const visited = visitation(state, [moved.param], moved.nextId ? [moved.nextId] : [moved.param]);
        if (visited) {
          neighbors = expansion.line;
          proof = visited;
        } else if (state.baseCase && state.collect) {
          neighbors = expansion.line;
          proof = { baseCase: state.baseCase, collect: state.collect };
          confidence = "medium";
        } else {
          return;
        }
      } else {
        return;
      }
    } else if (!search.stack) {
      const moved = stateTransitionParam(state, values);
      if (!moved) return;
      const visited = visitation(state, [moved.param], moved.nextId ? [moved.nextId] : [moved.param]);
      if (visited) {
        neighbors = expansion.line;
        proof = visited;
      } else if (state.baseCase && state.collect) {
        neighbors = expansion.line;
        proof = { baseCase: state.baseCase, collect: state.collect };
        confidence = "medium";
      } else {
        return;
      }
    } else {
      return;
    }
  } else {
    // 方向ループなしの四近傍。単純な数値再帰と区別するため全方向と入口の記録が必要。
    const step = unitStep(values, current);
    if (!step) return;
    state.steps.set(step, line);
    if (state.steps.size !== 4) return;
    proof = visitation(state, current, current);
    if (!proof) return;
    neighbors = Math.min(...state.steps.values());
  }

  if (search.result && confidence !== "high") return;
  const mode = search.stack
    ? { stack: search.stack, while: search.start, pop, append: line }
    : { function: search.start, recurse: line };
  search.result = {
    algorithm: "DFS", confidence,
    evidence: { ...mode, neighbors, ...proof },
  };
}

function mark(state: State, visit: Visit) {
  state.marks.push(visit);
  // append の直後に記録する書き方でも、次の pop より前なら同じ遷移として扱う。
  if (state.pending) transition(state, state.pending.values, state.pending.line);
}

function recordCollection(state: State, receiver: string, value: Node, line: number) {
  const { search, current, expansion } = state;
  if (!search || search.stack || state.collect) return;
  if (current.includes(receiver) || state.stacks.has(receiver)) return;
  const refs = valueRefs(value);
  const usesState = current.some(param => param && refs.has(param))
    || (!!expansion && [...expansion.derived.keys()].some(name => refs.has(name)));
  if (usesState) state.collect = line;
}

function call(state: State, node: Node) {
  const { search } = state;
  if (!search || node.type !== "call") return;
  const line = node.startPosition.row + 1;
  const { receiver, method } = queueMethod(node);
  const values = args(node);
  if (search.stack && receiver === search.name) {
    if (method === "popleft" || method === "appendleft") search.invalid = true;
    if (method === "append" && values.length === 1) {
      const items = parts(values[0]);
      transition(state, items, line);
      state.pending = { values: items, line };
    }
    if (method === "extend" && values.length === 1 && state.pop && !state.expansion) {
      const source = adjacencySource(values[0]) || state.aliases.get(aliasName(values[0]))?.source || "";
      if (source && same(state.current, [source])) {
        const proof = visitation(state, state.current, state.current);
        if (proof) search.result = {
          algorithm: "DFS", confidence: "high",
          evidence: {
            stack: search.stack, while: search.start, pop: state.pop,
            neighbors: line, extend: line, ...proof,
          },
        };
      }
    }
  } else if (method === "add" && receiver && values.length === 1) {
    const key = setKey(values[0]);
    if (key.key.length || key.expr) {
      mark(state, {
        store: receiver, shape: "set", ...key, line, position: node.startIndex,
      });
    }
    recordCollection(state, receiver, values[0], line);
  } else if (method === "append" && receiver && values.length === 1) {
    recordCollection(state, receiver, values[0], line);
  } else if (!search.stack && identifier(field(node, "function")) === search.name) {
    transition(state, values, line);
  }
}

function scanExprCalls(state: State, expr: Node) {
  for (const node of callsWithin(expr)) call(state, node);
}

// if cond and dfs(v) のように短絡評価で前段の条件が成立した状態で呼ばれる再帰を追跡する。
function scanConditionCalls(test: Node, state: State) {
  const expr = unwrap(test);
  if (expr.type === "boolean_operator") {
    const op = field(expr, "operator").type;
    const [left, right] = children(expr);
    if (left && right && (op === "and" || op === "or")) {
      scanConditionCalls(left, state);
      const next = branch(state);
      if (next.expansion) next.expansion.conditional = true;
      addConditions(next, left, op === "and");
      scanConditionCalls(right, next);
      return;
    }
  }
  if (expr.type === "not_operator") {
    scanConditionCalls(field(expr, "argument"), state);
    return;
  }
  scanExprCalls(state, expr);
}

function invalidateVariable(state: State, id: string) {
  state.stacks.delete(id);
  state.aliases.delete(id);
  for (const [alias, ref] of state.aliases) {
    if (ref.source === id || ref.container === id) state.aliases.delete(alias);
  }
  state.marks = state.marks.filter(item => item.store !== id && !item.key.includes(id) && !item.exprRefs?.includes(id));
  state.unvisited = state.unvisited.filter(item => item.store !== id && !item.key.includes(id) && !item.exprRefs?.includes(id));
  state.matrixEdges = state.matrixEdges.filter(edge => edge.store !== id && !edge.indices.includes(id));
  if (id === state.search?.name) state.search.invalid = true;
  if (state.current.includes(id)) state.current = state.current.map(name => name === id ? "" : name);
  if (state.expansion) {
    state.expansion.variables = state.expansion.variables.filter(name => name !== id);
    state.expansion.coordinates.delete(id);
    state.expansion.derived.delete(id);
    for (const [name, param] of state.expansion.derived) {
      if (param === id) state.expansion.derived.delete(name);
    }
  }
}

function assign(state: State, node: Node, line: number) {
  const left = field(node, "left");
  const value = node.childForFieldName("right");
  if (!value) return;
  const right = unwrap(value);
  const ids = names(left);
  const { search, expansion } = state;

  if (search && right.type === "call" && search.stack) {
    const { receiver, method } = queueMethod(right);
    if (receiver === search.name && method === "pop") {
      const indices = args(right);
      if (indices.length && (indices.length !== 1 || indices[0].text !== "-1")) {
        search.invalid = true;
        return;
      }
      for (const id of ids) invalidateVariable(state, id);
      state.pop = line;
      state.current = ids;
      state.expansion = undefined;
      state.pending = undefined;
      state.aliases.clear();
      state.marks = [];
      state.unvisited = [];
      state.excluded = [];
      state.ordered = [];
      state.matrixEdges = [];
      state.steps.clear();
      return;
    }
  }

  // 右辺の評価は左辺への代入より先に行われるため、右辺の別名参照と再帰呼び出しを先に評価する。
  const rightAdj = ids.length === 1
    ? (adjacencyRef(right) ?? state.aliases.get(aliasName(right))) : undefined;
  const derivedBySlot = expansion && !expansion.source ? parts(right).map(expr => {
    const refs = valueRefs(expr);
    if (!expansion.variables.some(v => refs.has(v))) return "";
    return state.current.find(param => param && refs.has(param)) ?? "";
  }) : [];
  const coordBySlot = expansion && !expansion.source ? parts(right).map(expr =>
    coordinateSource(expr, state.current, expansion.variables)) : [];

  if (search) scanExprCalls(state, right);

  for (const id of ids) invalidateVariable(state, id);

  if (ids.length === 1 && (right.type === "list" || isDequeCall(right) ||
      (right.type === "call" && field(right, "function").text === "list"))) {
    state.stacks.set(ids[0], line);
  }
  if (!search) return;

  if (ids.length === 1 && rightAdj && state.current.includes(rightAdj.source)) {
    state.aliases.set(ids[0], rightAdj);
  }

  if (left.type === "subscript") {
    const visit = flag(left);
    if (visit) {
      state.marks = state.marks.filter(item =>
        item.store !== visit.store || item.shape !== visit.shape || !same(item.key, visit.key));
      const tile = symbol(right);
      if (tile || ["True", "1"].includes(right.text)) mark(state, { ...visit, symbol: tile });
    }
  }
  if (expansion && !expansion.source) {
    ids.forEach((id, i) => {
      if (coordBySlot[i]) expansion.coordinates.set(id, coordBySlot[i]);
      if (derivedBySlot[i]) expansion.derived.set(id, derivedBySlot[i]);
    });
  }
}

function analyzeIf(node: Node, state: State, results: DfsDetection[]) {
  const line = node.startPosition.row + 1;
  const test = field(node, "condition");
  const body = field(node, "consequence");
  if (state.search) scanConditionCalls(test, state);

  const positive = branch(state);
  if (positive.expansion) positive.expansion.conditional = true;
  addConditions(positive, test, true);
  scan(body, positive, results);

  const alternatives = children(node).filter(n => ["elif_clause", "else_clause"].includes(n.type));
  const paths = [positive];
  let fallback = branch(state);
  addConditions(fallback, test, false);
  for (const alternative of alternatives) {
    const negative = branch(fallback);
    paths.push(negative);
    if (negative.expansion) negative.expansion.conditional = true;
    if (alternative.type === "elif_clause") {
      analyzeIf(alternative, negative, results);
      addConditions(fallback, field(alternative, "condition"), false);
    } else {
      scan(field(alternative, "body"), negative, results);
    }
  }
  const last = children(body).at(-1)?.type;
  if (!alternatives.length && (last === "continue_statement" || last === "return_statement")) {
    if (last === "return_statement" && !state.expansion) {
      state.baseCase ??= line;
      if (positive.collect) state.collect ??= positive.collect;
    }
    if (state.expansion) state.expansion.conditional = true;
    addConditions(state, test, false);
    return;
  }
  // 合流点では、片方の分岐で上書きされた変数を同じ探索対象として扱わない。
  for (const path of paths) {
    for (const [name, creation] of state.stacks) {
      if (path.stacks.get(name) !== creation) state.stacks.delete(name);
    }
    for (const [alias, ref] of state.aliases) {
      const other = path.aliases.get(alias);
      if (other?.source !== ref.source || other?.container !== ref.container) state.aliases.delete(alias);
    }
    state.current = state.current.map((id, i) => path.current[i] === id ? id : "");
    state.marks = state.marks.filter(item => path.marks.includes(item));
    if (state.expansion && path.expansion) {
      const variables = path.expansion.variables;
      state.expansion.variables = state.expansion.variables.filter(id => variables.includes(id));
      for (const [name, param] of state.expansion.derived) {
        if (path.expansion.derived.get(name) !== param) state.expansion.derived.delete(name);
      }
    }
  }
}

function scan(block: Node, state: State, results: DfsDetection[]) {
  for (const node of children(block)) {
    const line = node.startPosition.row + 1;
    switch (node.type) {
      case "function_definition": {
        const search: Search = { name: field(node, "name").text, start: line };
        scan(field(node, "body"), start(search, parameters(node)), results);
        if (search.result && !search.invalid) results.push(search.result);
        break;
      }
      case "decorated_definition":
        scan(node, start(), results);
        break;
      case "class_definition":
        scan(field(node, "body"), start(), results);
        break;
      case "while_statement": {
        const name = stackCondition(field(node, "condition"));
        const stack = state.stacks.get(name);
        const search: Search | undefined = stack ? { name, start: line, stack } : undefined;
        const nested = start(search);
        nested.stacks = new Map(state.stacks);
        scan(field(node, "body"), nested, results);
        if (search?.result && !search.invalid) results.push(search.result);
        break;
      }
      case "for_statement": {
        const nested = branch(state);
        const variables = names(field(node, "left"));
        const iterable = field(node, "right");
        const directSource = adjacencySource(iterable);
        const aliasSource = !directSource ? state.aliases.get(aliasName(iterable))?.source ?? "" : "";
        const source = directSource || aliasSource;
        for (const id of variables) {
          nested.stacks.delete(id);
          state.stacks.delete(id);
          nested.aliases.delete(id);
          state.aliases.delete(id);
          for (const [alias, ref] of nested.aliases) {
            if (ref.source === id || ref.container === id) nested.aliases.delete(alias);
          }
          for (const [alias, ref] of state.aliases) {
            if (ref.source === id || ref.container === id) state.aliases.delete(alias);
          }
        }
        nested.pending = undefined;
        nested.expansion = undefined;
        if (state.current.length && !variables.some(id => state.current.includes(id) || id === state.search?.name)) {
          nested.expansion = {
            source: state.current.includes(source) ? source : "",
            rangeLoop: !source && isRangeCall(iterable),
            line, variables, coordinates: new Map(), derived: new Map(), conditional: false,
          };
          if (variables.length === 2 && fourNeighbors(iterable, state.current)) {
            variables.forEach((id, i) => nested.expansion?.coordinates.set(id, state.current[i]));
          }
        }
        scan(field(node, "body"), nested, results);
        break;
      }
      case "if_statement":
        analyzeIf(node, state, results);
        break;
      case "expression_statement": {
        const expr = children(node)[0];
        if (expr.type === "assignment") assign(state, expr, line);
        else if (expr.type === "augmented_assignment") scanExprCalls(state, field(expr, "right"));
        else scanExprCalls(state, expr);
        break;
      }
      case "return_statement": {
        const value = node.firstNamedChild;
        if (value) scanExprCalls(state, value);
        return;
      }
      case "continue_statement":
      case "break_statement":
      case "raise_statement":
        return;
    }
  }
}

export function detectDfs(root: Node): DfsDetection[] {
  const results: DfsDetection[] = [];
  scan(root, start(), results);
  return results.sort((a, b) => a.evidence.neighbors - b.evidence.neighbors);
}
