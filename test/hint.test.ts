import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { createGame, dispatch } from '../src/engine/engine';
import {
  LEVEL_HINT_YARD,
  LEVEL_LOADING,
  LEVEL_SWITCH_SCENARIO,
} from '../src/engine/seed';
import { evaluateGoals } from '../src/engine/goals';
import {
  HintReport,
  isHintAligned,
  searchHints,
  stateKey,
} from '../src/engine/hint';
import { cellById } from '../src/engine/grid';
import { Action, Level } from '../src/engine/types';
import * as idb from '../src/db/idb';

const pos = (s: ReturnType<typeof createGame>, id: string) => {
  const v = s.vehicles.find((x) => x.id === id)!;
  const c = cellById(s.cells, v.cellId)!;
  return `${c.x},${c.y}`;
};

/** 按报告动作在独立副本完整走一遍，返回终态 */
function walk(level: Level, report: HintReport) {
  let s = createGame(level);
  for (const a of report.actions) {
    const r = dispatch(level, s, a);
    if (!r.ok) throw new Error(`计划动作被拒：${JSON.stringify(a)} ${r.rejection?.code}`);
    s = r.state;
  }
  return s;
}

describe('提示搜索引擎：最少性与两路等价', () => {
  it('装车关：宏与逐格两路代价一致且复验通过，并比内置 21 步脚本更短（20 步）', async () => {
    const g = createGame(LEVEL_LOADING);
    const macro = await searchHints(LEVEL_LOADING, g, { mode: 'macro', budget: 40 });
    const cell = await searchHints(LEVEL_LOADING, g, { mode: 'cell', budget: 40 });
    expect(macro.status).toBe('solved');
    expect(cell.status).toBe('solved');
    expect(macro.cost).toBe(cell.cost);
    expect(macro.cost).toBe(20);
    expect(macro.cost!).toBeLessThan(LEVEL_LOADING.solution!.length); // 20 < 21
    expect(macro.provenShortest && cell.provenShortest).toBe(true);
    expect(macro.replay?.ok && cell.replay?.ok).toBe(true);
    const end = walk(LEVEL_LOADING, macro);
    expect(evaluateGoals(LEVEL_LOADING, end).allOk).toBe(true);
  });

  it('长直段挂脱关：两路都得 27 个按钮，宏展开后逐格动作数恰为代价', async () => {
    const g = createGame(LEVEL_HINT_YARD);
    const macro = await searchHints(LEVEL_HINT_YARD, g, { mode: 'macro', budget: 60 });
    const cell = await searchHints(LEVEL_HINT_YARD, g, { mode: 'cell', budget: 45, nodeCap: 60000 });
    expect(macro.status).toBe('solved');
    expect(cell.status).toBe('solved');
    expect(macro.cost).toBe(27);
    expect(cell.cost).toBe(macro.cost); // 两路最优代价一致
    expect(macro.replay?.ok).toBe(true);
    // 边权总和（宏长度）+ 单步动作数 == 恢复出的逐格按钮数
    const macroWeight = macro.macros.reduce((n, m) => n + m.length, 0);
    const nonMacroActions = macro.actions.length - macroWeight;
    expect(macro.actions.length).toBe(macro.cost);
    expect(nonMacroActions + macroWeight).toBe(macro.cost!);
    // 宏记录的下标区间合法且不重叠
    let cursor = 0;
    for (const m of macro.macros) {
      expect(m.startIndex).toBeGreaterThanOrEqual(cursor);
      cursor = m.startIndex + m.length;
    }
    expect(cursor).toBeLessThanOrEqual(macro.actions.length);
  }, 40000);
});

describe('提示：宏截断点与中途挂车/指定停位', () => {
  it('宏不会跨过 (8,4) 指定停位，且计划包含中途挂车与强制脱钩', async () => {
    const g = createGame(LEVEL_HINT_YARD);
    const report = await searchHints(LEVEL_HINT_YARD, g, { mode: 'macro', budget: 60 });
    expect(report.status).toBe('solved');

    // 复验轨迹中必须出现一次挂接（北支路红车链）与至少一次脱钩
    const events = report.replay!.steps.flatMap((st) => (st.linkEvent ? [st.linkEvent.type] : []));
    expect(events).toContain('couple');
    expect(events).toContain('uncouple');

    // 逐格复验：每步移动只走一格，不存在“长宏当一步”
    let s = createGame(LEVEL_HINT_YARD);
    for (const st of report.replay!.steps) {
      const r = dispatch(LEVEL_HINT_YARD, s, st.action);
      expect(r.ok).toBe(true);
      s = r.state;
      if (st.action.type === 'move') {
        for (const m of r.state.lastMove!.moves) {
          expect(Math.abs(m.tx - m.fx) + Math.abs(m.ty - m.fy)).toBe(1);
        }
      }
      expect(stateKey(s)).toBe(st.stateKey); // 复验指纹与记录一致
    }

    // 终局：两台同色红车按身份入南股道，Q 精确停在直段 (8,4)
    expect(pos(s, 'hint-r2')).toBe('10,5');
    expect(pos(s, 'hint-r1')).toBe('10,6');
    expect(pos(s, 'hint-q')).toBe('8,4');
    expect(evaluateGoals(LEVEL_HINT_YARD, s).allOk).toBe(true);

    // 达标只在最后一步出现：宏没有提前在 (8,4) 截断后又跨过它
    const firstPark = report.replay!.steps.findIndex((st) => st.goal.allOk);
    expect(firstPark).toBe(report.actions.length - 1);
  }, 40000);

  it('同色不同身份不能合并：状态指纹区分同色车换位，且原计划不满足交换后的身份目标', async () => {
    // 1) 仅交换两台同色红车的格位，指纹必须不同（key 以车辆 id 为准）
    const ga = createGame(LEVEL_HINT_YARD);
    const gb = createGame(LEVEL_HINT_YARD);
    const r2a = ga.vehicles.find((v) => v.id === 'hint-r2')!;
    const r1a = ga.vehicles.find((v) => v.id === 'hint-r1')!;
    const r2b = gb.vehicles.find((v) => v.id === 'hint-r2')!;
    const r1b = gb.vehicles.find((v) => v.id === 'hint-r1')!;
    const cellR2 = r2a.cellId;
    const cellR1 = r1a.cellId;
    r2b.cellId = cellR1;
    r1b.cellId = cellR2;
    expect(stateKey(ga)).not.toBe(stateKey(gb));

    // 2) 交换目标身份期望后，原关卡的最优计划不再达标（同色也不可互换）
    const swapped: Level = structuredClone(LEVEL_HINT_YARD);
    swapped.id = 'test-hint-swap-identity';
    swapped.goals[0].expects = [
      { match: 'id', value: 'hint-r1' },
      { match: 'id', value: 'hint-r2' },
    ];
    const orig = await searchHints(LEVEL_HINT_YARD, createGame(LEVEL_HINT_YARD), { mode: 'macro', budget: 60 });
    expect(orig.status).toBe('solved');
    const origEnd = walk(swapped, orig);
    expect(evaluateGoals(swapped, origEnd).allOk).toBe(false);
    // 具体差异：南股道第 1 读格停的是 R2，而交换后期望 R1
    const slot0 = evaluateGoals(swapped, origEnd).goals[0].slots[0];
    expect(slot0.status).toBe('wrong');
  }, 40000);
});

describe('提示：预算语义、无解证明与取消', () => {
  it('预算太小只报未证最短，不冒充无解', async () => {
    const report = await searchHints(LEVEL_LOADING, createGame(LEVEL_LOADING), {
      mode: 'macro',
      budget: 3,
    });
    expect(report.status).toBe('budget-exhausted');
    expect(report.exhausted).toBe(false);
    expect(report.cost).toBeNull();
  });

  it('目标车辆永不存在时穷尽可达状态并证明无解（空轨往返不造成无限循环）', async () => {
    const level: Level = {
      ...LEVEL_SWITCH_SCENARIO,
      id: 'test-unreachable-goal',
      goals: [
        {
          id: 'g-x',
          name: '不可能的目标',
          cells: ['cell-1-5'],
          expects: [{ match: 'color', value: 'red' }],
        },
      ],
      vehicles: LEVEL_SWITCH_SCENARIO.vehicles.filter((v) => v.kind === 'loco'),
      links: [],
    };
    const report = await searchHints(level, createGame(level), { mode: 'cell', budget: 60 });
    expect(report.status).toBe('unsolvable');
    expect(report.exhausted).toBe(true);
    expect(report.expanded).toBeLessThan(200); // 状态去重 + 宏上限使空轨循环有界
  });

  it('没有目标股道直接判无解并说明原因', async () => {
    const report = await searchHints(LEVEL_SWITCH_SCENARIO, createGame(LEVEL_SWITCH_SCENARIO), {
      mode: 'macro',
      budget: 20,
    });
    expect(report.status).toBe('unsolvable');
    expect(report.reason).toContain('目标');
  });

  it('禁止挂接后装车关不可解：不挂车就无法移动静止货车', async () => {
    const report = await searchHints(LEVEL_LOADING, createGame(LEVEL_LOADING), {
      mode: 'macro',
      budget: 30,
      excludeKinds: ['couple'],
    });
    expect(report.status).not.toBe('solved');
    expect(report.cost).toBeNull();
    const normal = await searchHints(LEVEL_LOADING, createGame(LEVEL_LOADING), { mode: 'macro', budget: 40 });
    expect(normal.status).toBe('solved');
    expect(normal.actions.some((a) => a.type === 'couple')).toBe(true);
  });

  it('长直段关禁止脱钩则不可解：两个独立目标区域要求车串分裂（脱钩是必要动作）', async () => {
    const report = await searchHints(LEVEL_HINT_YARD, createGame(LEVEL_HINT_YARD), {
      mode: 'macro',
      budget: 40,
      excludeKinds: ['uncouple'],
    });
    expect(report.status).not.toBe('solved');
    expect(report.cost).toBeNull();
    const normal = await searchHints(LEVEL_HINT_YARD, createGame(LEVEL_HINT_YARD), { mode: 'macro', budget: 60 });
    expect(normal.status).toBe('solved');
    expect(normal.actions.some((a) => a.type === 'uncouple')).toBe(true);
  }, 60000);

  it('取消信号生效：返回 cancelled 且无计划', async () => {
    const report = await searchHints(LEVEL_LOADING, createGame(LEVEL_LOADING), {
      mode: 'cell',
      budget: 40,
      token: { cancelled: true },
      yieldEvery: 1,
    });
    expect(report.status).toBe('cancelled');
    expect(report.actions).toEqual([]);
  });

  it('已达标局面返回 0 步计划', async () => {
    const g = createGame(LEVEL_LOADING);
    // 直接构造一个已满足目标的状态
    const place = (id: string, cellId: string) => g.vehicles.find((v) => v.id === id)!.cellId = cellId;
    place('load-red', 'cell-9-6');
    place('load-blue', 'cell-9-7');
    place('load-green', 'cell-9-8');
    place('load-loco', 'cell-8-5');
    const report = await searchHints(LEVEL_LOADING, g, { mode: 'macro', budget: 20 });
    expect(report.status).toBe('already-won');
    expect(report.cost).toBe(0);
  });
});

describe('提示：局面漂移失效与保存恢复', () => {
  it('执行计划中对齐，手动切岔/撤销后旧提示失效再恢复', async () => {
    const level = LEVEL_HINT_YARD;
    const report = await searchHints(level, createGame(level), { mode: 'macro', budget: 60 });
    let s = createGame(level);
    expect(isHintAligned(report, s, 0)).toBe(true);

    // 按计划走 3 步
    for (let i = 0; i < 3; i += 1) {
      s = dispatch(level, s, report.actions[i]).state;
    }
    expect(isHintAligned(report, s, 3)).toBe(true);

    // 玩家手动切岔：偏离轨迹
    const sw = s.cells.find((c) => c.kind === 'switch')!;
    const drifted = dispatch(level, s, { type: 'switch', cellId: sw.id }).state;
    expect(isHintAligned(report, drifted, 3)).toBe(false);

    // 撤销手动切岔（切回）：指纹恢复，重新对齐
    const undone = dispatch(level, drifted, { type: 'switch', cellId: sw.id }).state;
    expect(isHintAligned(report, undone, 3)).toBe(true);
  }, 40000);

  it('存档/读档后状态指纹一致，提示仍对齐（保存中断恢复）', async () => {
    const level = LEVEL_HINT_YARD;
    const report = await searchHints(level, createGame(level), { mode: 'macro', budget: 60 });
    let s = createGame(level);
    for (let i = 0; i < 5; i += 1) s = dispatch(level, s, report.actions[i]).state;
    s.levelId = 'test-hint-persist';
    await idb.saveSession(s);
    const loaded = await idb.loadSession('test-hint-persist');
    expect(loaded).toBeTruthy();
    expect(stateKey(loaded!)).toBe(stateKey(s));
    expect(isHintAligned(report, loaded!, 5)).toBe(true);
    await idb.deleteSession('test-hint-persist');
  }, 40000);

  it('复验逐步差异：挂脱事件与目标计数随步变化，末步达标', async () => {
    const report = await searchHints(LEVEL_HINT_YARD, createGame(LEVEL_HINT_YARD), {
      mode: 'macro',
      budget: 60,
    });
    const steps = report.replay!.steps;
    expect(steps.every((st) => st.ok)).toBe(true);
    const coupleStep = steps.find((st) => st.linkEvent?.type === 'couple')!;
    const uncoupleStep = steps.find((st) => st.linkEvent?.type === 'uncouple')!;
    expect(coupleStep.index).toBeLessThan(uncoupleStep.index);
    expect(steps[steps.length - 1].goal.allOk).toBe(true);
    // 中间步不可能提前达标
    expect(steps.slice(0, -1).some((st) => st.goal.allOk)).toBe(false);
    // 每步都带目标差异摘要
    expect(steps.every((st) => typeof st.goal.ok === 'number' && Array.isArray(st.goal.unparked))).toBe(true);
  }, 40000);
});
