import type { Node } from "web-tree-sitter";
import type { DetectionResult } from "../../../core/types.ts";
import { isDequeCall, queueMethod } from "../../../utils/python/queue.ts";
import { args, children, field, keyNames, names, parts, unwrap } from "../../../utils/python/ast.ts";
import {
  cell, guards, incrementsDistance, queueCondition, references, same, type Cell, type Guard,
} from "./expressions.ts";

export type BfsDetection = DetectionResult<"BFS", {
  deque: number;
  while: number;
  popleft: number;
  neighbors: number;
  unvisited: number;
  mark: number;
  append: number;
  distance?: number;
}>;

interface Loop {
  queue: string;
  created: number;
  line: number;
  excluded: boolean;
  result?: BfsDetection;
}

interface Visit extends Guard {
  mark?: number;
  append?: number;
  distance?: number;
}

interface Expansion {
  line: number;
  variables: string[];
  adjacent: boolean;
  // グリッドでは次の座標がどの現在座標から作られたかを記録する。
  coordinates: Map<string, string>;
  visits: Visit[];
}

interface State {
  queues: Map<string, number>;
  loop?: Loop;
  popped?: { line: number; variables: string[] };
  expansion?: Expansion;
}

function branch(state: State): State {
  const { expansion } = state;
  return {
    ...state,
    queues: new Map(state.queues),
    expansion: expansion && {
      ...expansion,
      coordinates: new Map(expansion.coordinates),
      visits: expansion.visits.map(visit => ({ ...visit })),
    },
  };
}

function checkVisit(state: State, condition: Node, truth: boolean) {
  const { expansion, popped } = state;
  if (!expansion || !popped) return;
  for (const guard of guards(condition, truth)) {
    const ids = guard.indices;
    if (!ids.length || guard.store === state.loop?.queue) continue;
    // 番兵の名前は限定しないが、現在地や次の頂点そのものとの比較は除く。
    const compared = guard.comparedWith;
    if (compared && (popped.variables.includes(compared) || expansion.variables.includes(compared)
        || expansion.coordinates.has(compared))) continue;
    if (ids.length > popped.variables.length) continue;
    const matches = expansion.adjacent
      ? ids.every(id => expansion.variables.includes(id))
      : ids.every((id, i) => expansion.coordinates.get(id) === popped.variables[i]);
    if (matches) expansion.visits.push(guard);
  }
}

function record(state: State, visit: Visit) {
  const { loop, popped, expansion } = state;
  if (!loop || !popped || !expansion || !visit.mark || !visit.append) return;
  if (loop.result && (!visit.distance || loop.result.confidence === "high")) return;
  loop.result = {
    algorithm: "BFS",
    confidence: visit.distance ? "high" : "medium",
    evidence: {
      deque: loop.created, while: loop.line, popleft: popped.line,
      neighbors: expansion.line, unvisited: visit.line, mark: visit.mark,
      append: visit.append, ...(visit.distance && { distance: visit.distance }),
    },
  };
}

function updateCell(state: State, target: Cell, value: Node, line: number) {
  const { expansion, popped } = state;
  if (!expansion || !popped) return;
  const distance = incrementsDistance(target, value, popped.variables);
  for (const visit of expansion.visits) {
    if (!same(target.indices, visit.indices)) continue;
    if (target.store === visit.store && target.shape !== visit.shape) continue;
    if (distance) visit.distance = line;
    if (target.store === visit.store) {
      const flag = ["True", "1"].includes(value.text);
      visit.mark = distance || (visit.kind === "flag" && flag) ? line : undefined;
    }
    record(state, visit);
  }
}

function processCall(state: State, call: Node, line: number) {
  const { loop, expansion, popped } = state;
  if (!loop) return;
  const { receiver, method } = queueMethod(call);
  // 先に通常の append が見つかっても、同じ while の別分岐で覆り得る。
  if (receiver === loop.queue && (method === "appendleft" || method === "pop")) {
    loop.excluded = true;
  }
  if (!expansion || !popped) return;
  const argumentsList = args(call);
  if (argumentsList.length !== 1) return;
  const items = parts(argumentsList[0]);
  for (const visit of expansion.visits) {
    const ids = visit.indices;
    if (receiver === loop.queue && method === "append" &&
        items.length === popped.variables.length &&
        ids.every((id, i) => items[i]?.type === "identifier" && items[i].text === id)) {
      visit.append = line;
    }
    if (visit.kind === "set" && receiver === visit.store && method === "add" &&
        same(keyNames(argumentsList[0]), ids)) {
      visit.mark = line;
    }
    record(state, visit);
  }
}

function assign(state: State, node: Node, line: number) {
  const left = field(node, "left");
  const value = unwrap(field(node, "right"));
  const target = cell(left);
  if (target) return updateCell(state, target, value, line);

  const ids = names(left);
  for (const id of ids) {
    state.queues.delete(id);
    if (state.loop?.queue === id) state.loop.excluded = true;
    if (state.popped?.variables.includes(id)) {
      state.popped = undefined;
      state.expansion = undefined;
    }
  }
  if (ids.length === 1 && isDequeCall(value)) state.queues.set(ids[0], line);
  if (state.loop && value.type === "call") {
    const { receiver, method } = queueMethod(value);
    if (receiver === state.loop.queue && method === "popleft" && !args(value).length) {
      state.popped = { line, variables: ids };
      state.expansion = undefined;
      return;
    }
    processCall(state, value, line);
  }

  const { expansion, popped } = state;
  if (!expansion || !popped) return;
  const values = parts(value);
  for (const [i, id] of ids.entries()) {
    expansion.visits = expansion.visits.filter(v => !v.indices.includes(id) && v.store !== id);
    expansion.variables = expansion.variables.filter(variable => variable !== id);
    expansion.coordinates.delete(id);
    const expr = values[i];
    if (expr?.type !== "binary_operator" || !["+", "-"].includes(field(expr, "operator").type)) continue;
    const current = popped.variables.find(name => references(expr, [name]));
    if (current && references(expr, expansion.variables)) expansion.coordinates.set(id, current);
  }
}

function analyzeIf(node: Node, state: State, results: BfsDetection[]) {
  const condition = field(node, "condition");
  const body = field(node, "consequence");
  const positive = branch(state);
  checkVisit(positive, condition, true);
  scan(body, positive, results);

  const paths = [positive];
  const alternatives = children(node).filter(n => ["elif_clause", "else_clause"].includes(n.type));
  for (const alternative of alternatives) {
    const negative = branch(state);
    paths.push(negative);
    checkVisit(negative, condition, false);
    if (alternative.type === "elif_clause") analyzeIf(alternative, negative, results);
    else scan(field(alternative, "body"), negative, results);
  }
  // 分岐内の更新は外側に持ち出さない。continue の後だけ否定条件が確定する。
  if (!alternatives.length && children(body).at(-1)?.type === "continue_statement") {
    checkVisit(state, condition, false);
    return;
  }
  // いずれかの経路で再代入された変数を、分岐前と同一と仮定しない。
  for (const path of paths) {
    for (const [name, line] of state.queues) {
      if (path.queues.get(name) !== line) state.queues.delete(name);
    }
    if (path.popped !== state.popped) {
      state.popped = undefined;
      state.expansion = undefined;
    }
  }
}

function scan(block: Node, state: State, results: BfsDetection[]) {
  for (const statement of children(block)) {
    const line = statement.startPosition.row + 1;
    switch (statement.type) {
      case "function_definition":
      case "class_definition":
        scan(field(statement, "body"), { queues: new Map() }, results);
        break;
      case "decorated_definition":
        scan(statement, { queues: new Map() }, results);
        break;
      case "expression_statement": {
        const expr = children(statement)[0];
        if (expr.type === "assignment" && expr.childForFieldName("right")) assign(state, expr, line);
        if (expr.type === "call") processCall(state, expr, line);
        break;
      }
      case "while_statement": {
        const queue = queueCondition(field(statement, "condition"));
        const created = queue && state.queues.get(queue);
        const loop: Loop | undefined = queue && created
          ? { queue, created, line, excluded: false } : undefined;
        scan(field(statement, "body"), { queues: new Map(state.queues), loop }, results);
        if (loop?.result && !loop.excluded) results.push(loop.result);
        break;
      }
      case "for_statement": {
        const nested = branch(state);
        const variables = names(field(statement, "left"));
        // Python の for 変数はループを抜けた後にも残る。
        for (const id of variables) {
          nested.queues.delete(id);
          state.queues.delete(id);
        }
        const current = nested.popped?.variables;
        if (nested.loop && variables.includes(nested.loop.queue)) nested.loop.excluded = true;
        if (current && !variables.some(id => current.includes(id))) {
          nested.expansion = {
            line, variables, coordinates: new Map(), visits: [],
            adjacent: references(field(statement, "right"), current),
          };
        } else {
          nested.expansion = undefined;
        }
        scan(field(statement, "body"), nested, results);
        break;
      }
      case "if_statement":
        analyzeIf(statement, state, results);
        break;
      case "continue_statement":
      case "break_statement":
      case "return_statement":
        return;
    }
  }
}

/** inspectPython の同期コールバック。構文木の参照は結果に含めない。 */
export function detectBfs(root: Node): BfsDetection[] {
  const results: BfsDetection[] = [];
  scan(root, { queues: new Map() }, results);
  return results.sort((a, b) => a.evidence.while - b.evidence.while);
}
