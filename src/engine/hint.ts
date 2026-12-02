// 可执行提示搜索引擎：在与进路联锁完全独立的隔离状态上求“最少按钮操作”编组计划。
//
// 动作集合（每次按钮计 1）：
//   1) 向任一可动方向移一格（move head/tail）；
//   2) 切一个空闲道岔（switch）；
//   3) 挂一处（couple）；
//   4) 脱一处（uncouple）。
// 机车空跑同样计操作；目标沿父任务（level.goals）逐格判定，直接复用 evaluateGoals。
//
// 搜索状态（stateKey）显式包含：
//   - 每辆车的身份 id + 格位 + 机车朝向；
//   - 每条连接（实际挂接关系）；
//   - 每个道岔的岔位；
//   - 车串占格路径由“车辆格位 + 连接”唯一推导（buildChainGraph），不单独存。
// 同色但身份 id 不同的车辆不可互换：key 以车辆 id 为准，颜色相同的不同目标不会被合并。
//
// 两路搜索，均求最少总操作：
//   - cell ：逐格 BFS，状态直观，长直段会产生大量重复中间态；
//   - macro：把“无分岔段（直段/固定弯段）上同向连续行驶”压成宏边的有权搜索（Dijkstra），
//            宏在所有可挂脱位置、目标停位、道岔决策处截断，边权 = 压缩的原始逐格按钮数，
//            绝不把长宏当一步；恢复出的执行计划始终是逐格 Action[]。
//
// 所有迁移都走引擎本体 dispatch/planMove（单一事实源），提示不复制任何裁决规则。
import {
  Action,
  Cell,
  GameState,
  Level,
  MoveEnd,
  Vehicle,
} from './types';
import { dispatch, planMove } from './engine';
import { buildChainGraph } from './chains';
import { cellById, cellsConnected, buildCellIndex } from './grid';
import { evaluateGoals } from './goals';

export type HintMode = 'cell' | 'macro';

export type HintStatus =
  | 'already-won' // 当前局面已满足目标
  | 'solved' // 找到计划，且已证最短
  | 'budget-exhausted' // 预算内穷尽，未找到；更短界未证
  | 'unsolvable' // 整个可达状态空间穷尽，证明无解
  | 'cancelled' // 被外部取消（切换关卡/发起新搜索）
  | 'limit'; // 触发展开节点上限，未穷尽，不能下无解结论

/** 取消信号：UI 在切换关卡/重新搜索时把 cancelled 置 true */
export interface HintCancelToken {
  cancelled: boolean;
}

export interface HintMacro {
  /** 在恢复出的逐格动作序列中的起始下标（0-based） */
  startIndex: number;
  /** 被压缩的逐格移动按钮数（= 边权 = 代价） */
  length: number;
  end: MoveEnd;
  vehicleId: string;
  vehicleLabel: string;
  fromCellId: string;
  toCellId: string;
}

export interface GoalDigest {
  ok: number;
  empty: number;
  loco: number;
  wrong: number;
  /** 仍未进入任何目标股道的货车标签 */
  unparked: string[];
  /** 非 ok 槽位的简述（坐标 + 信息） */
  pending: string[];
  allOk: boolean;
}

export interface ReplayStep {
  /** 1-based 按钮序号 */
  index: number;
  action: Action;
  label: string;
  ok: boolean;
  code?: string;
  message?: string;
  linkEvent?: { type: 'couple' | 'uncouple'; a: string; b: string; aLabel: string; bLabel: string };
  goal: GoalDigest;
  /** 该步执行后的状态指纹：UI 据此判断玩家是否偏离计划（手动切岔/撤销/挂脱） */
  stateKey: string;
}

export interface HintReplay {
  ok: boolean;
  steps: ReplayStep[];
  finalState: GameState;
}

export interface HintReport {
  status: HintStatus;
  mode: HintMode;
  budget: number;
  nodeCap: number;
  /** 找到时的总按钮数（含机车空跑、切岔与挂脱） */
  cost: number | null;
  /** 搜索在该代价以下是否完整穷尽（solved 且复验通过即“已证最短”） */
  provenShortest: boolean;
  /** 整个可达状态空间是否已穷尽 */
  exhausted: boolean;
  expanded: number;
  generated: number;
  /** 恢复出的逐格可执行动作（宏已展开） */
  actions: Action[];
  /** macro 模式下的宏压缩记录（cell 模式为空） */
  macros: HintMacro[];
  /** 隔离裁决器复验记录 */
  replay: HintReplay | null;
  /** 计划起点局面的 stateKey，用于局面漂移后判定旧提示失效 */
  originKey: string;
  reason: string;
  ms: number;
}

export interface HintOptions {
  mode: HintMode;
  /** 最大按钮操作数（边权总和）预算 */
  budget?: number;
  /** 展开状态节点上限（UI 防卡死），触顶返回 status='limit' */
  nodeCap?: number;
  /** 单条宏行驶的最大格数（防空轨循环无限拉长） */
  maxRunLength?: number;
  /** 取消信号；每让出一次事件循环时检查 */
  token?: HintCancelToken;
  /** 每展开多少个状态让出一次事件循环（保持 UI 响应） */
  yieldEvery?: number;
  /** 排除某类按钮动作（用于证明“某动作是必要的”，如禁止脱钩后目标不可达） */
  excludeKinds?: Array<Action['type']>;
}

const DEFAULT_BUDGET = 40;
const DEFAULT_CAP_CELL = 50000;
const DEFAULT_CAP_MACRO = 18000;
const DEFAULT_MAX_RUN = 40;
const DEFAULT_YIELD_EVERY = 250;

const nextTick = (): Promise<void> =>
  new Promise((resolve) => {
    setTimeout(resolve, 0);
  });

// ---------------- 状态指纹 ----------------

function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/**
 * 搜索状态指纹：车辆身份格位（含机车朝向）+ 道岔岔位 + 实际连接。
 * 车串的完整占格路径由格位与连接经 buildChainGraph 唯一确定，故无需冗余编码。
 */
export function stateKey(s: GameState): string {
  const pos = s.vehicles
    .map((v) => `${v.id}@${v.cellId}>${v.facing}`)
    .sort();
  const switches = s.cells
    .filter((c): c is Extract<Cell, { kind: 'switch' }> => c.kind === 'switch')
    .map((c) => `${c.id}=${c.choice}`)
    .sort();
  const links = s.links
    .map((l) => pairKey(l.a, l.b))
    .sort();
  return `P[${pos.join(',')}]S[${switches.join(',')}]L[${links.join(',')}]`;
}

// ---------------- 目标摘要 ----------------

function digestGoal(level: Level, s: GameState): GoalDigest {
  const ev = evaluateGoals(level, s);
  let ok = 0;
  let empty = 0;
  let loco = 0;
  let wrong = 0;
  const pending: string[] = [];
  for (const g of ev.goals) {
    for (const slot of g.slots) {
      if (slot.status === 'ok') ok += 1;
      else {
        if (slot.status === 'empty') empty += 1;
        else if (slot.status === 'loco') loco += 1;
        else wrong += 1;
        pending.push(`(${slot.x},${slot.y})${slot.message.slice(0, 18)}`);
      }
    }
  }
  return {
    ok,
    empty,
    loco,
    wrong,
    unparked: ev.unparkedWagons.map((v) => v.label),
    pending,
    allOk: ev.allOk,
  };
}

// ---------------- 动作文案（复验/UI 展示） ----------------

export function describeAction(s: GameState, a: Action): string {
  const vlabel = (id: string) => s.vehicles.find((v) => v.id === id)?.label ?? id;
  const clabel = (id: string) => {
    const c = cellById(s.cells, id);
    return c ? `(${c.x},${c.y})` : id;
  };
  switch (a.type) {
    case 'move': {
      const v = s.vehicles.find((x) => x.id === a.vehicleId);
      if (!v) return `移动 ${a.vehicleId}`;
      const c = cellById(s.cells, v.cellId);
      return `${a.end === 'head' ? '向首端' : '向尾端'}移一格：${v.label} 离开 ${c ? `(${c.x},${c.y})` : v.cellId}`;
    }
    case 'switch':
      return `切道岔 ${clabel(a.cellId)}（A↔B）`;
    case 'couple':
      return `挂接：${vlabel(a.a)} — ${vlabel(a.b)}`;
    case 'uncouple': {
      if (a.linkId) {
        const lk = s.links.find((l) => l.id === a.linkId);
        if (lk) return `脱钩：${vlabel(lk.a)} — ${vlabel(lk.b)}`;
      }
      if (a.a && a.b) return `脱钩：${vlabel(a.a)} — ${vlabel(a.b)}`;
      return '脱钩（指定连接）';
    }
  }
}

// ---------------- 邻接迁移生成 ----------------

interface RunMacro {
  end: MoveEnd;
  vehicleId: string;
  vehicleLabel: string;
  fromCellId: string;
  toCellId: string;
  length: number;
}

interface Edge {
  state: GameState;
  /** 边权：原始按钮次数（宏 = 逐格移动数） */
  cost: number;
  /** 恢复用逐格动作（单边移动/切岔/挂脱长度 1；宏长度 = cost） */
  steps: Action[];
  macro: RunMacro | null;
}

interface ParentRec {
  parent: string | null;
  g: number;
  edge: Edge | null;
}

/** 当前状态下，某车列端部是否已经与另一车列端部几何相邻（可挂位置） */
function hasCoupleOpportunity(s: GameState, chainVehicleId: string): boolean {
  const graph = buildChainGraph(s.vehicles, s.links);
  const index = buildCellIndex(s.cells);
  const chain = graph.chainOf.get(chainVehicleId);
  if (!chain) return false;
  const endpoints = [chain.ids[0], chain.ids[chain.ids.length - 1]];
  for (const epId of endpoints) {
    const ep = s.vehicles.find((v) => v.id === epId);
    if (!ep) continue;
    const epCell = cellById(s.cells, ep.cellId);
    if (!epCell) continue;
    for (const other of s.vehicles) {
      if (other.id === epId) continue;
      const otherChain = graph.chainOf.get(other.id);
      if (!otherChain || otherChain === chain) continue;
      const isOtherEndpoint =
        otherChain.ids[0] === other.id || otherChain.ids[otherChain.ids.length - 1] === other.id;
      if (!isOtherEndpoint) continue;
      const otherCell = cellById(s.cells, other.cellId);
      if (otherCell && cellsConnected(index, epCell, otherCell)) return true;
    }
  }
  return false;
}

/** 事件停位集合：目标读格 + 当前每条连接两端车辆所在格（脱钩候选停位） */
function eventCells(level: Level, s: GameState): Set<string> {
  const set = new Set<string>();
  for (const g of level.goals) for (const cid of g.cells) set.add(cid);
  for (const lk of s.links) {
    const a = s.vehicles.find((v) => v.id === lk.a);
    const b = s.vehicles.find((v) => v.id === lk.b);
    if (a) set.add(a.cellId);
    if (b) set.add(b.cellId);
  }
  return set;
}

/**
 * 沿固定端方向展开连续行驶。
 * - stopEveryCell=true（逐格模式）：每个前缀都出一条权 1 的边；
 * - stopEveryCell=false（宏模式）：仅在截断点出边，但始终保留“最大可行驶终点”，
 *   保证长直段尽头（车挡/受阻）与空轨循环封顶处的状态不丢失。截断点：
 *     a) 最前端压上道岔格（可切岔决策）；
 *     b) 车串任一节车辆压上事件停位（目标停位 / 指定脱钩停位）；
 *     c) 车列端部与其他车列几何相邻（可挂位置）；
 *     d) 下一步受阻（占用/死路/道岔不相容/无轨）或达到单宏上限（最大行驶终点）。
 *   截断处仍继续向前延伸更长宏（“停下操作”与“继续行驶”两种选择都保留）。
 */
function expandRun(
  level: Level,
  s0: GameState,
  vehicleId: Vehicle['id'],
  end: MoveEnd,
  stopEveryCell: boolean,
  events: Set<string>,
  maxRunLength: number,
): Edge[] {
  const out: Edge[] = [];
  const startVehicle = s0.vehicles.find((v) => v.id === vehicleId);
  if (!startVehicle) return out;
  const fromCellId = startVehicle.cellId;
  let cur = s0;
  const steps: Action[] = [];

  // 逐格模式：只出一条权 1 的单步边（BFS 每条边等权，FIFO 即最短序）
  if (stopEveryCell) {
    const plan = planMove(cur, vehicleId, end);
    if (!plan.ok) return out;
    const action: Action = { type: 'move', vehicleId, end };
    const res = dispatch(level, cur, action);
    if (!res.ok) return out;
    out.push({ state: res.state, cost: 1, steps: [action], macro: null });
    return out;
  }

  for (let len = 1; len <= maxRunLength; len += 1) {
    const plan = planMove(cur, vehicleId, end);
    if (!plan.ok) break; // 受阻：占用 / 死路 / 道岔不相容 / 无轨
    const action: Action = { type: 'move', vehicleId, end };
    const res = dispatch(level, cur, action);
    if (!res.ok) break; // 与 planMove 不一致时保守停止（不应发生）
    cur = res.state;
    steps.push(action);

    // 下一步是否还能继续（用于识别最大行驶终点）
    const nextPlan = planMove(cur, vehicleId, end);
    const reachedRunEnd = !nextPlan.ok || len === maxRunLength;

    let truncate = reachedRunEnd;
    if (!truncate) {
      const leadCell = plan.targetCell;
      if (leadCell.kind === 'switch') truncate = true; // a) 最前端压上道岔格
      // a2) 道岔前一格：再走一步最前端即进入道岔，是“停车切岔”的决策接近位
      if (!truncate && nextPlan.ok && nextPlan.targetCell.kind === 'switch') truncate = true;
      if (!truncate) {
        const graph = buildChainGraph(cur.vehicles, cur.links);
        const chain = graph.chainOf.get(vehicleId);
        if (chain) {
          for (const vid of chain.ids) {
            const vv = cur.vehicles.find((x) => x.id === vid);
            if (vv && events.has(vv.cellId)) {
              truncate = true; // b) 车串任一节压上目标/脱钩事件停位
              break;
            }
          }
        }
      }
      if (!truncate && hasCoupleOpportunity(cur, vehicleId)) truncate = true; // c) 可挂
    }

    if (truncate) {
      const v = cur.vehicles.find((x) => x.id === vehicleId)!;
      const leadCell = plan.targetCell;
      out.push({
        state: cur,
        cost: len,
        steps: steps.slice(),
        macro: {
          end,
          vehicleId,
          vehicleLabel: v.label,
          fromCellId,
          toCellId: leadCell.id,
          length: len,
        },
      });
    }
  }
  return out;
}

/** 生成一个状态的全部合法后继（迁移本身经引擎裁决，失败的尝试不产生边） */
function neighbors(
  level: Level,
  s: GameState,
  mode: HintMode,
  maxRunLength: number,
  exclude: ReadonlySet<Action['type']>,
): Edge[] {
  const edges: Edge[] = [];
  const graph = buildChainGraph(s.vehicles, s.links);
  const events = eventCells(level, s);
  const stopEveryCell = mode === 'cell';

  // 1) 移动：每个含机车的车列可向首/尾端行动；静止货车链无机车不可自移
  if (!exclude.has('move')) {
    for (const chain of graph.chains) {
      if (!chain.loco) continue;
      for (const end of ['head', 'tail'] as const) {
        edges.push(...expandRun(level, s, chain.loco.id, end, stopEveryCell, events, maxRunLength));
      }
    }
  }

  // 2) 切空闲道岔（占用道岔引擎必拒 SWITCH_OCCUPIED，直接不生成）
  if (!exclude.has('switch')) {
    for (const cell of s.cells) {
      if (cell.kind !== 'switch') continue;
      if (s.vehicles.some((v) => v.cellId === cell.id)) continue;
      const action: Action = { type: 'switch', cellId: cell.id };
      const res = dispatch(level, s, action);
      if (res.ok) edges.push({ state: res.state, cost: 1, steps: [action], macro: null });
    }
  }

  // 3) 挂接：枚举不同车列间的端部对，合法性（相邻接通/端点/双机车/同链）交给 checkCouple
  if (!exclude.has('couple')) {
    const triedPairs = new Set<string>();
    for (let i = 0; i < graph.chains.length; i += 1) {
      const ci = graph.chains[i];
      const endsI = [ci.ids[0], ci.ids[ci.ids.length - 1]];
      for (let j = i + 1; j < graph.chains.length; j += 1) {
        const cj = graph.chains[j];
        const endsJ = [cj.ids[0], cj.ids[cj.ids.length - 1]];
        for (const a of endsI) {
          for (const b of endsJ) {
            const key = pairKey(a, b);
            if (triedPairs.has(key)) continue;
            triedPairs.add(key);
            const action: Action = { type: 'couple', a, b };
            const res = dispatch(level, s, action);
            if (res.ok) edges.push({ state: res.state, cost: 1, steps: [action], macro: null });
          }
        }
      }
    }
  }

  // 4) 脱钩：当前每条实际连接都可脱（NO_LINK 不可能出现）。
  //    用车辆对而非 linkId：连接 id 由引擎 uid 动态生成，隔离复验/重放时新派发的 id 不同，
  //    车辆对是稳定标识，findLink 同样能定位连接。
  if (!exclude.has('uncouple')) {
    for (const lk of s.links) {
      const action: Action = { type: 'uncouple', a: lk.a, b: lk.b };
      const res = dispatch(level, s, action);
      if (res.ok) edges.push({ state: res.state, cost: 1, steps: [action], macro: null });
    }
  }

  return edges;
}

// ---------------- 最小二叉堆（Dijkstra） ----------------

class MinHeap {
  private keys: string[] = [];
  private gs: number[] = [];

  get size(): number {
    return this.keys.length;
  }

  push(key: string, g: number): void {
    this.keys.push(key);
    this.gs.push(g);
    let i = this.keys.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.gs[p] <= this.gs[i]) break;
      this.swap(i, p);
      i = p;
    }
  }

  pop(): { key: string; g: number } | undefined {
    if (this.keys.length === 0) return undefined;
    const key = this.keys[0];
    const g = this.gs[0];
    const lastKey = this.keys.pop()!;
    const lastG = this.gs.pop()!;
    if (this.keys.length > 0) {
      this.keys[0] = lastKey;
      this.gs[0] = lastG;
      let i = 0;
      for (;;) {
        const l = i * 2 + 1;
        const r = l + 1;
        let smallest = i;
        if (l < this.keys.length && this.gs[l] < this.gs[smallest]) smallest = l;
        if (r < this.keys.length && this.gs[r] < this.gs[smallest]) smallest = r;
        if (smallest === i) break;
        this.swap(i, smallest);
        i = smallest;
      }
    }
    return { key, g };
  }

  private swap(i: number, j: number): void {
    [this.keys[i], this.keys[j]] = [this.keys[j], this.keys[i]];
    [this.gs[i], this.gs[j]] = [this.gs[j], this.gs[i]];
  }
}

// ---------------- 隔离复验 ----------------

function replayPlan(level: Level, start: GameState, actions: Action[]): HintReplay {
  let s: GameState = structuredClone(start);
  const steps: ReplayStep[] = [];
  let allOk = true;

  for (let i = 0; i < actions.length; i += 1) {
    const action = actions[i];
    const label = describeAction(s, action);
    const beforeLinks = new Map(s.links.map((l) => [pairKey(l.a, l.b), l]));
    const res = dispatch(level, s, action);
    let linkEvent: ReplayStep['linkEvent'];
    if (res.ok) {
      const after = new Set(res.state.links.map((l) => pairKey(l.a, l.b)));
      const vlabel = (st: GameState, id: string) =>
        st.vehicles.find((v) => v.id === id)?.label ?? id;
      for (const [pk, lk] of beforeLinks) {
        if (!after.has(pk)) {
          linkEvent = {
            type: 'uncouple',
            a: lk.a,
            b: lk.b,
            aLabel: vlabel(res.state, lk.a),
            bLabel: vlabel(res.state, lk.b),
          };
        }
      }
      for (const lk of res.state.links) {
        const pk = pairKey(lk.a, lk.b);
        if (!beforeLinks.has(pk)) {
          linkEvent = {
            type: 'couple',
            a: lk.a,
            b: lk.b,
            aLabel: vlabel(res.state, lk.a),
            bLabel: vlabel(res.state, lk.b),
          };
        }
      }
    }
    s = res.state;
    if (!res.ok) allOk = false;
    steps.push({
      index: i + 1,
      action,
      label,
      ok: res.ok,
      code: res.rejection?.code,
      message: res.rejection?.message,
      linkEvent,
      goal: digestGoal(level, s),
      stateKey: stateKey(s),
    });
    if (!res.ok) break;
  }

  const finalAllOk = evaluateGoals(level, s).allOk;
  return { ok: allOk && finalAllOk, steps, finalState: s };
}

// ---------------- 主入口 ----------------

export async function searchHints(level: Level, start: GameState, options: HintOptions): Promise<HintReport> {
  const t0 = Date.now();
  const mode = options.mode;
  const budget = options.budget ?? DEFAULT_BUDGET;
  const nodeCap = options.nodeCap ?? (mode === 'cell' ? DEFAULT_CAP_CELL : DEFAULT_CAP_MACRO);
  const maxRunLength = options.maxRunLength ?? DEFAULT_MAX_RUN;
  const yieldEvery = options.yieldEvery ?? DEFAULT_YIELD_EVERY;
  const token = options.token;
  const exclude = new Set<Action['type']>(options.excludeKinds ?? []);
  const originKey = stateKey(start);

  const cancelledReport = (): HintReport => ({
    mode,
    budget,
    nodeCap,
    status: 'cancelled',
    cost: null,
    provenShortest: false,
    exhausted: false,
    expanded,
    generated,
    actions: [],
    macros: [],
    replay: null,
    originKey,
    reason: '搜索已被取消（切换关卡或发起了新的提示搜索）。',
    ms: Date.now() - t0,
  });

  const base = {
    mode,
    budget,
    nodeCap,
    expanded: 0,
    generated: 0,
    originKey,
    ms: 0,
  };

  // 起点即目标
  if (evaluateGoals(level, start).allOk) {
    const replay = replayPlan(level, start, []);
    return {
      ...base,
      status: 'already-won',
      cost: 0,
      provenShortest: true,
      exhausted: true,
      actions: [],
      macros: [],
      replay,
      reason: '当前局面已经满足全部目标读格，无需任何操作。',
      ms: Date.now() - t0,
    };
  }

  if (level.goals.length === 0) {
    return {
      ...base,
      status: 'unsolvable',
      cost: null,
      provenShortest: false,
      exhausted: true,
      actions: [],
      macros: [],
      replay: null,
      reason: '本关没有设置任何目标股道，不存在“编组完成”状态；请先在编辑器中布置目标读序。',
      ms: Date.now() - t0,
    };
  }

  const best = new Map<string, ParentRec>(); // stateKey -> 最优父记录（边内保存迁移后状态）
  best.set(originKey, { parent: null, g: 0, edge: null });
  let generated = 1;
  let expanded = 0;
  let goalKey: string | null = null;
  let hitCap = false;
  let cancelled = false;
  let budgetNodesLeft = false; // 仍存在预算内未展开节点（区分“穷尽无解”与“预算耗尽”）

  const stateOf = (key: string): GameState =>
    key === originKey ? start : best.get(key)!.edge!.state;

  const consider = (key: string, g: number, parent: string, edge: Edge): boolean => {
    if (g > budget) return false;
    const prev = best.get(key);
    if (prev && prev.g <= g) return false;
    best.set(key, { parent, g, edge });
    generated += 1;
    return true;
  };

  /** 周期性让出事件循环并检查取消；返回 true 表示已取消 */
  const breathe = async (): Promise<boolean> => {
    if (expanded % yieldEvery !== 0) return false;
    await nextTick();
    if (token?.cancelled) {
      cancelled = true;
      return true;
    }
    return false;
  };

  if (mode === 'cell') {
    // 逐格 BFS：每条边权 1，FIFO 按 g 非降序处理（头指针避免 shift 的 O(n)）
    const queue: Array<{ key: string; g: number }> = [{ key: originKey, g: 0 }];
    let head = 0;
    while (head < queue.length) {
      const { key, g } = queue[head++];
      const rec = best.get(key)!;
      if (rec.g !== g) continue; // 过期队列项（已被更优 g 覆盖）
      if (g >= budget) {
        budgetNodesLeft = true;
        continue;
      }
      if (expanded >= nodeCap) {
        hitCap = true;
        break;
      }
      expanded += 1;
      if (await breathe()) break;
      const s = stateOf(key);
      const edges = neighbors(level, s, 'cell', maxRunLength, exclude);
      let found = false;
      for (const edge of edges) {
        const ng = g + edge.cost;
        const nk = stateKey(edge.state);
        if (consider(nk, ng, key, edge)) {
          if (evaluateGoals(level, edge.state).allOk) {
            goalKey = nk;
            found = true;
            break;
          }
          queue.push({ key: nk, g: ng });
        }
      }
      if (found) break;
    }
    if (head < queue.length) budgetNodesLeft = true;
  } else {
    // 宏模式 Dijkstra：边权为原始按钮次数，有权搜索保证最优
    const heap = new MinHeap();
    heap.push(originKey, 0);
    while (heap.size > 0) {
      const { key, g } = heap.pop()!;
      const rec = best.get(key)!;
      if (rec.g !== g) continue; // 过期堆项
      if (g >= budget) {
        budgetNodesLeft = true;
        continue;
      }
      if (expanded >= nodeCap) {
        hitCap = true;
        break;
      }
      expanded += 1;
      if (await breathe()) break;
      const s = stateOf(key);
      const edges = neighbors(level, s, 'macro', maxRunLength, exclude);
      let found = false;
      for (const edge of edges) {
        const ng = g + edge.cost;
        const nk = stateKey(edge.state);
        if (consider(nk, ng, key, edge)) {
          if (evaluateGoals(level, edge.state).allOk) {
            goalKey = nk;
            found = true;
            break;
          }
          heap.push(nk, ng);
        }
      }
      if (found) break;
    }
    if (heap.size > 0) budgetNodesLeft = true;
  }

  if (cancelled) return cancelledReport();

  // 未触顶且没有预算内剩余节点：可达空间已穷尽
  const exhausted = !hitCap && !budgetNodesLeft && goalKey === null;

  if (!goalKey) {
    const status: HintStatus = hitCap ? 'limit' : exhausted ? 'unsolvable' : 'budget-exhausted';
    const reason =
      status === 'unsolvable'
        ? `已穷尽全部可达状态（展开 ${expanded} / 生成 ${generated}，预算 ${budget} 步）：不存在满足目标读序的局面，可判定无解。`
        : status === 'limit'
          ? `已触发展开节点上限（${nodeCap}），搜索未穷尽：当前没有候选计划，也不能据此断言无解；可调高预算/节点上限后重试。`
          : `预算 ${budget} 个按钮内已穷尽 ${expanded} 个状态仍无候选：已证 ${budget} 步内无解，但是否存在更长可行计划尚未证明（不以未找到代替无解证明）。`;
    return {
      ...base,
      status,
      cost: null,
      provenShortest: false,
      exhausted,
      expanded,
      generated,
      actions: [],
      macros: [],
      replay: null,
      reason,
      ms: Date.now() - t0,
    };
  }

  // 回溯父链，恢复逐格动作与宏记录
  const chain: Array<{ edge: Edge; g: number }> = [];
  let curKey: string | null = goalKey;
  while (curKey && curKey !== originKey) {
    const rec = best.get(curKey);
    if (!rec || !rec.edge || rec.parent === null) break;
    chain.push({ edge: rec.edge, g: rec.g });
    curKey = rec.parent;
  }
  chain.reverse();

  const actions: Action[] = [];
  const macros: HintMacro[] = [];
  for (const item of chain) {
    const startIndex = actions.length;
    actions.push(...item.edge.steps);
    if (item.edge.macro) {
      macros.push({
        startIndex,
        length: item.edge.macro.length,
        end: item.edge.macro.end,
        vehicleId: item.edge.macro.vehicleId,
        vehicleLabel: item.edge.macro.vehicleLabel,
        fromCellId: item.edge.macro.fromCellId,
        toCellId: item.edge.macro.toCellId,
      });
    }
  }

  const cost = actions.length; // 每条逐格动作恰为一次按钮；宏边权总和 == 展开后动作数
  const replay = replayPlan(level, start, actions);

  return {
    ...base,
    status: 'solved',
    cost,
    // BFS/Dijkstra 按 g 非降序穷尽了所有更短状态：首达目标即最短；复验再兜底
    provenShortest: replay.ok,
    exhausted: false,
    expanded,
    generated,
    actions,
    macros,
    replay,
    reason:
      `找到 ${cost} 个按钮的编组计划（${mode === 'cell' ? '逐格 BFS' : '宏压缩有权搜索'}，` +
      `展开 ${expanded} 状态 / 生成 ${generated} 状态），已证该代价下最短；` +
      `隔离裁决器复验 ${replay.ok ? '全部通过' : '存在失败步（不应发生）'}。`,
    ms: Date.now() - t0,
  };
}

/** 局面是否仍与提示起点一致（不一致则旧提示只能留作参考、禁止执行） */
export function isHintStale(report: HintReport, current: GameState): boolean {
  return stateKey(current) !== report.originKey;
}

/**
 * 玩家已按计划执行 cursor 步后，当前局面是否仍与复验轨迹对齐。
 * cursor=0 时比对计划起点指纹；否则比对第 cursor 步复验后的指纹。
 * 玩家自行切岔/撤销/挂脱都会改变指纹 → 返回 false，旧计划立即不可继续执行。
 */
export function isHintAligned(report: HintReport, current: GameState, cursor: number): boolean {
  if (report.status !== 'solved' && report.status !== 'already-won') return false;
  if (cursor === 0) return stateKey(current) === report.originKey;
  const step = report.replay?.steps[cursor - 1];
  return !!step && stateKey(current) === step.stateKey;
}

/** 计划中下一步动作（已执行到 cursor 步）；越界返回 null */
export function nextHintAction(report: HintReport, cursor: number): Action | null {
  if (report.status !== 'solved' && report.status !== 'already-won') return null;
  return report.actions[cursor] ?? null;
}
