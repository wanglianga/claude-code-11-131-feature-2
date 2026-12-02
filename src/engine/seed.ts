// 内置关卡与轨道构造工具。所有坐标均为格坐标：x 向右、y 向下。
import {
  Action,
  Cell,
  ColorId,
  Dir,
  Level,
  Link,
  Vehicle,
} from './types';
import { cellCoordId } from './types';

const BASE_TS = 1733040000000;

// ---- 格构造器（id 默认用坐标，便于目标引用） ----

export function hCell(x: number, y: number, id: string = cellCoordId(x, y)): Cell {
  return { id, kind: 'plain', x, y, ports: [3, 1] as [Dir, Dir] }; // W-E
}

export function vCell(x: number, y: number, id: string = cellCoordId(x, y)): Cell {
  return { id, kind: 'plain', x, y, ports: [0, 2] as [Dir, Dir] }; // N-S
}

export function curveCell(x: number, y: number, p0: Dir, p1: Dir, id?: string): Cell {
  return { id: id ?? cellCoordId(x, y), kind: 'plain', x, y, ports: [p0, p1] };
}

export function switchCell(
  x: number,
  y: number,
  trunk: Dir,
  branchA: Dir,
  branchB: Dir,
  choice: 'A' | 'B' = 'A',
  id: string = cellCoordId(x, y),
): Cell {
  return { id, kind: 'switch', x, y, trunk, branchA, branchB, choice };
}

export function bufferCell(x: number, y: number, port: Dir, id: string = cellCoordId(x, y)): Cell {
  return { id, kind: 'buffer', x, y, port };
}

export function vehicle(
  id: string,
  kind: Vehicle['kind'],
  color: ColorId,
  label: string,
  x: number,
  y: number,
  facing: Dir = 1,
): Vehicle {
  return { id, kind, color, label, cellId: cellCoordId(x, y), facing };
}

export function link(id: string, a: string, b: string): Link {
  return { id, a, b };
}

// ====================================================================
// 关卡 1：装车作业（自带、脚本解法已验证可完成）
//
// 布局示意（y=5 为主干线，x 向右）：
//
//  北装车线 x=5：  G绿(5,2挡) — B蓝(5,3) — R红(5,4)
//                                   | 支端N
//  主线 y=5：  x0..4  ── SW1(5,5) 干W/支E(直)·N(岔，初始A=东直) ── x6..8 ── SW2(9,5) 干W/支E·S(目标线) ── x10..12
//                                                                                     | 支端S
//  南目标线 x=9：                                              R红(9,6) → B蓝(9,7) → G绿(9,8挡)
//
//  解法：机车东行接近 SW1 → 切北岔 → 进入道岔并挂接静止三色车链 →
//        首端推进把整列拉回西侧直股（SW1 清空）→ 切回东直 →
//        尾端推进东行过 SW1 → 在 SW2 前切南岔 → 把三节货车按 红→蓝→绿
//        的读序送入目标股道 (9,6)(9,7)(9,8) → 脱开机车 → 终点判定通过。
// ====================================================================

export const LEVEL_LOADING: Level = {
  id: 'builtin-loading-yard',
  name: '装车作业 · 三色货车入线',
  author: '工坊内置',
  description:
    '把北装车线上的红、蓝、绿三节货车挂到机车上，经 SW1 北岔拉出、回到主线后东行，' +
    '在 SW2 切入南目标股道，按读序【红 → 蓝 → 绿】停入第 1/2/3 读格，最后脱开机车。' +
    '机车不算货车；全部读格颜色正确且货车全部入位即过关。可点击右上角「播放解法」观看已裁决的完整步骤。',
  width: 13,
  height: 9,
  tags: ['教学', '装车', '可完成', '道岔', '挂接脱钩'],
  builtin: true,
  createdAt: BASE_TS,
  updatedAt: BASE_TS,
  cells: [
    // 主线 y=5，x=0..12（x=5、x=9 为道岔）
    ...Array.from({ length: 13 }, (_, x) => {
      if (x === 5) return switchCell(5, 5, 3, 1, 0, 'A'); // 干端W，A=E直，B=N北岔
      if (x === 9) return switchCell(9, 5, 3, 1, 2, 'A'); // 干端W，A=E直，B=S南岔
      return hCell(x, 5);
    }),
    // 北装车线（初始货车链）
    vCell(5, 4),
    vCell(5, 3),
    bufferCell(5, 2, 2), // 车挡端口朝南
    // 南目标股道
    vCell(9, 6),
    vCell(9, 7),
    bufferCell(9, 8, 0), // 车挡端口朝北
  ],
  vehicles: [
    vehicle('load-loco', 'loco', 'yellow', 'L1 机车', 1, 5, 1),
    vehicle('load-red', 'wagon', 'red', 'R1 红车', 5, 4, 0),
    vehicle('load-blue', 'wagon', 'blue', 'B1 蓝车', 5, 3, 0),
    vehicle('load-green', 'wagon', 'green', 'G1 绿车', 5, 2, 0),
  ],
  links: [link('load-lk-rb', 'load-red', 'load-blue'), link('load-lk-bg', 'load-blue', 'load-green')],
  goals: [
    {
      id: 'goal-south-yard',
      name: 'T3 南目标股道（读序：道岔端 → 车挡端）',
      cells: ['cell-9-6', 'cell-9-7', 'cell-9-8'],
      expects: [
        { match: 'color', value: 'red' },
        { match: 'color', value: 'blue' },
        { match: 'color', value: 'green' },
      ],
    },
  ],
  solution: [
    { type: 'move', vehicleId: 'load-loco', end: 'head' }, // 1  L (1,5)->(2,5)
    { type: 'move', vehicleId: 'load-loco', end: 'head' }, // 2  ->(3,5)
    { type: 'move', vehicleId: 'load-loco', end: 'head' }, // 3  ->(4,5)
    { type: 'switch', cellId: 'cell-5-5' }, // 4  SW1 A东直 -> B北岔
    { type: 'move', vehicleId: 'load-loco', end: 'head' }, // 5  L -> SW1(5,5)
    { type: 'couple', a: 'load-loco', b: 'load-red' }, // 6  挂接静止三色链
    { type: 'move', vehicleId: 'load-loco', end: 'head' }, // 7  拉出：L->(4,5), R->SW1
    { type: 'move', vehicleId: 'load-loco', end: 'head' }, // 8  L->(3,5), B->SW1
    { type: 'move', vehicleId: 'load-loco', end: 'head' }, // 9  L->(2,5), G->SW1
    { type: 'move', vehicleId: 'load-loco', end: 'head' }, // 10 L->(1,5)，SW1 清空
    { type: 'switch', cellId: 'cell-5-5' }, // 11 SW1 B北岔 -> A东直
    { type: 'move', vehicleId: 'load-loco', end: 'tail' }, // 12 G->SW1
    { type: 'move', vehicleId: 'load-loco', end: 'tail' }, // 13 G->(6,5), B->SW1
    { type: 'move', vehicleId: 'load-loco', end: 'tail' }, // 14 R->SW1
    { type: 'move', vehicleId: 'load-loco', end: 'tail' }, // 15 L->SW1, G->(8,5)
    { type: 'switch', cellId: 'cell-9-5' }, // 16 SW2 A东直 -> B南岔（此时 SW2 空）
    { type: 'move', vehicleId: 'load-loco', end: 'tail' }, // 17 G->SW2
    { type: 'move', vehicleId: 'load-loco', end: 'tail' }, // 18 G->(9,6)，沿南岔
    { type: 'move', vehicleId: 'load-loco', end: 'tail' }, // 19 G->(9,7)
    { type: 'move', vehicleId: 'load-loco', end: 'tail' }, // 20 G->(9,8挡)，R/B/G 就位
    { type: 'uncouple', a: 'load-loco', b: 'load-red' }, // 21 脱开机车，目标达成
  ],
};

// ====================================================================
// 关卡 2：道岔完整场景（三节车入岔 → 尾出岔 → 切岔 → 倒回被拒 → 恢复）
// 初始岔位 B=北支；车列 [S0机车(1,5), S1红(2,5), S2蓝(3,5), S3绿(4,5)]
// 脚本化断言见 engine/scenarios.ts 的 switch-narrative 检查。
// ====================================================================

export const LEVEL_SWITCH_SCENARIO: Level = {
  id: 'builtin-switch-scenario',
  name: '场景实验 · 三车入岔与切岔倒回',
  author: '工坊内置',
  description:
    '专门检验原子移动与道岔裁决：三节货车随机车组成 4 节车列，从西侧整列入北岔、' +
    '全部离开道岔后把岔位切到东直，再倒回时会因入口端口与岔位不相容而整列停住；' +
    '道岔被占用时切岔同样被拒。打开「自检」面板可运行带断言的完整剧本。',
  width: 9,
  height: 6,
  tags: ['场景', '道岔', '原子移动', '停止原因'],
  builtin: true,
  createdAt: BASE_TS,
  updatedAt: BASE_TS,
  cells: [
    hCell(0, 5),
    hCell(1, 5),
    hCell(2, 5),
    hCell(3, 5),
    hCell(4, 5),
    switchCell(5, 5, 3, 1, 0, 'B'), // 西干；A=东直；B=北岔（初始接通北）
    hCell(6, 5),
    hCell(7, 5),
    bufferCell(8, 5, 3), // 东端车挡朝西
    vCell(5, 4),
    vCell(5, 3),
    vCell(5, 2),
    bufferCell(5, 1, 2), // 北端车挡朝南
  ],
  vehicles: [
    vehicle('scn-loco', 'loco', 'yellow', 'S0 机车', 1, 5, 1),
    vehicle('scn-w1', 'wagon', 'red', 'S1 红', 2, 5, 1),
    vehicle('scn-w2', 'wagon', 'blue', 'S2 蓝', 3, 5, 1),
    vehicle('scn-w3', 'wagon', 'green', 'S3 绿', 4, 5, 1),
  ],
  links: [
    link('scn-lk-01', 'scn-loco', 'scn-w1'),
    link('scn-lk-02', 'scn-w1', 'scn-w2'),
    link('scn-lk-03', 'scn-w2', 'scn-w3'),
  ],
  goals: [],
};

// ====================================================================
// 可执行错误示例关卡
// ====================================================================

export const LEVEL_EX_COLLISION: Level = {
  id: 'builtin-ex-collision',
  name: '示例 · 撞占用格',
  author: '工坊内置',
  description: '机车向东走两步后，目标格被红色货车占用；引擎必须拒绝整步并指出被阻格与占用车辆。',
  width: 7,
  height: 3,
  tags: ['错误示例', '占用'],
  builtin: true,
  createdAt: BASE_TS,
  updatedAt: BASE_TS,
  cells: Array.from({ length: 7 }, (_, x) => hCell(x, 1)),
  vehicles: [
    vehicle('col-loco', 'loco', 'yellow', '撞-机车', 2, 1, 1),
    vehicle('col-wagon', 'wagon', 'red', '堵-红车', 4, 1, 1),
  ],
  links: [],
  goals: [],
};

export const LEVEL_EX_HOOK: Level = {
  id: 'builtin-ex-empty-hook',
  name: '示例 · 脱空钩',
  author: '工坊内置',
  description: '对不存在的连接执行脱钩（脱空钩）必须返回 NO_LINK 且状态不变；断开真实连接后两侧分裂。',
  width: 6,
  height: 3,
  tags: ['错误示例', '脱钩'],
  builtin: true,
  createdAt: BASE_TS,
  updatedAt: BASE_TS,
  cells: Array.from({ length: 6 }, (_, x) => hCell(x, 1)),
  vehicles: [
    vehicle('hook-a', 'wagon', 'red', '钩A 红', 2, 1, 1),
    vehicle('hook-b', 'wagon', 'blue', '钩B 蓝', 3, 1, 1),
  ],
  links: [link('hook-link-1', 'hook-a', 'hook-b')],
  goals: [],
};

export const LEVEL_EX_TWO_LOCO: Level = {
  id: 'builtin-ex-two-loco',
  name: '示例 · 两机车挂接',
  author: '工坊内置',
  description: '两台机车端部相邻且轨道接通，但合并后一列将含两台机车，必须拒绝并归因。',
  width: 6,
  height: 3,
  tags: ['错误示例', '挂接', '机车'],
  builtin: true,
  createdAt: BASE_TS,
  updatedAt: BASE_TS,
  cells: Array.from({ length: 6 }, (_, x) => hCell(x, 1)),
  vehicles: [
    vehicle('tl-a', 'loco', 'yellow', '机车甲', 1, 1, 1),
    vehicle('tl-b', 'loco', 'orange', '机车乙', 2, 1, 3),
  ],
  links: [],
  goals: [],
};

// ====================================================================
// 关卡 6：长直段挂脱（提示搜索引擎专用验证场）
//
// 布局示意：
//  北支路（可挂货车）x=6：挡(6,1) — R2红甲(6,3) — R1红乙(6,2)
//                                   | 支端N（SW1 初始 A=东直）
//  长直段 y=4：挡(0,4) — L机车(1,4) ···· SW1(6,4) 干W/支E直·N岔 ···· (8,4)指定脱钩停位 ···· SW2(10,4) 干W/支E直·S岔 — Q蓝车(11,4) — 挡(12,4)
//                                                                 | 支端S
//  南目标股道 x=10：                       R2(10,5) → R1(10,6) — 挡(10,7)
//
// 关键考点：
//  - 长直段被 SW1/SW2 两个道岔切成三段，宏搜索必须在道岔格及其前一格截断；
//  - (8,4) 是直段中间的“指定停位”（Q 的身份目标读格，可在该处脱钩），宏行驶不得压缩跨过；
//  - 北支路两台同色红车 R2/R1 身份目标不同（(10,5)=R2、(10,6)=R1），同色不可合并；
//  - 机车先中途挂北支路车链、送红车入南股道后必须脱钩（不脱钩就无法离串去拉 Q），
//    再东行空跑挂 Q、拉回 (8,4) 停位；机车空跑同样计按钮操作。
// ====================================================================

export const LEVEL_HINT_YARD: Level = {
  id: 'builtin-hint-yard',
  name: '提示演练 · 长直段挂脱与身份停位',
  author: '工坊内置',
  description:
    '机车先沿长直段东行，在 SW1 切北岔挂接两台同色红车（R2 甲 / R1 乙，身份目标不同），' +
    '拉出后送进 SW2 南目标股道并脱钩；再空跑东行挂接蓝车 Q，把它拉回直段中间的指定停位 (8,4)，' +
    '停位正确即满足该目标（也可在该处再手动脱钩）。用右侧「💡 可执行提示」可分别用逐格 BFS 与宏压缩有权搜索' +
    '求最少按钮计划：宏会在道岔、可挂位置与 (8,4) 目标停位截断，不会跨过指定停位，并可展开恢复出全部逐格动作。',
  width: 13,
  height: 9,
  tags: ['提示', '长直段', '宏压缩', '挂接脱钩', '身份目标'],
  builtin: true,
  createdAt: BASE_TS,
  updatedAt: BASE_TS,
  cells: [
    // 主直段 y=4，x=0..12（x=6、x=10 为道岔）
    ...Array.from({ length: 13 }, (_, x) => {
      if (x === 6) return switchCell(6, 4, 3, 1, 0, 'A'); // 干W，A=E直，B=N北支路
      if (x === 10) return switchCell(10, 4, 3, 1, 2, 'A'); // 干W，A=E直，B=S南目标
      return hCell(x, 4);
    }),
    bufferCell(0, 4, 1), // 西端车挡朝东
    bufferCell(12, 4, 3), // 东端车挡朝西
    // 北支路（同色红车链，R2 靠近道岔）
    vCell(6, 3),
    vCell(6, 2),
    bufferCell(6, 1, 2),
    // 南目标股道
    vCell(10, 5),
    vCell(10, 6),
    bufferCell(10, 7, 0),
  ],
  vehicles: [
    vehicle('hint-loco', 'loco', 'yellow', 'L 机车', 1, 4, 1),
    vehicle('hint-r2', 'wagon', 'red', 'R2 红车甲', 6, 3, 0),
    vehicle('hint-r1', 'wagon', 'red', 'R1 红车乙', 6, 2, 0),
    vehicle('hint-q', 'wagon', 'blue', 'Q 蓝车', 11, 4, 1),
  ],
  links: [link('hint-lk-r21', 'hint-r2', 'hint-r1')],
  goals: [
    {
      id: 'hint-goal-south',
      name: 'H1 南目标股道（身份读序：R2 甲 → R1 乙）',
      cells: ['cell-10-5', 'cell-10-6'],
      expects: [
        { match: 'id', value: 'hint-r2' },
        { match: 'id', value: 'hint-r1' },
      ],
    },
    {
      id: 'hint-goal-mid',
      name: 'H2 直段指定停位（(8,4) 必须停 Q 蓝车，可在此脱钩）',
      cells: ['cell-8-4'],
      expects: [{ match: 'id', value: 'hint-q' }],
    },
  ],
};

export const BUILTIN_LEVELS: Level[] = [
  LEVEL_LOADING,
  LEVEL_SWITCH_SCENARIO,
  LEVEL_HINT_YARD,
  LEVEL_EX_COLLISION,
  LEVEL_EX_HOOK,
  LEVEL_EX_TWO_LOCO,
];

export function createBlankLevel(name: string): Level {
  const ts = Date.now();
  return {
    id: `proj-${ts.toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
    name,
    author: '我',
    description: '在网格上绘制离散轨道、布置机车与货车、设置目标股道，然后切到试玩模式验证。',
    width: 16,
    height: 10,
    cells: [],
    vehicles: [],
    links: [],
    goals: [],
    tags: ['自定义'],
    createdAt: ts,
    updatedAt: ts,
  };
}
