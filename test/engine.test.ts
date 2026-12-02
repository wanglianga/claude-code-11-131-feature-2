import 'fake-indexeddb/auto';
import { describe, expect, it } from 'vitest';
import { runAllScenarios } from '../src/engine/scenarios';
import {
  LEVEL_LOADING,
  LEVEL_SWITCH_SCENARIO,
  LEVEL_EX_COLLISION,
  LEVEL_EX_HOOK,
  LEVEL_EX_TWO_LOCO,
} from '../src/engine/seed';
import { createGame, dispatch, planMove } from '../src/engine/engine';
import { evaluateGoals } from '../src/engine/goals';
import { buildChainGraph } from '../src/engine/chains';
import * as idb from '../src/db/idb';

describe('强制场景目录（与应用内自检同一套剧本）', () => {
  it('6 个可执行例子全部通过，含 IndexedDB 跨岔保存', async () => {
    const results = await runAllScenarios();
    const failed = results.filter((r) => !r.ok);
    for (const r of results) {
      if (!r.ok) {
        console.error(`\n[${r.id}] ${r.title} 失败断言:`);
        for (const a of r.assertions.filter((x) => !x.pass)) console.error(`  ✗ ${a.name}: ${a.detail}`);
      }
      console.log(`${r.ok ? 'PASS' : 'FAIL'} ${r.id} — ${r.summary} (${r.assertions.length} 断言)`);
    }
    expect(failed).toEqual([]);
  });
});

describe('装车关卡可完成性', () => {
  it('脚本解法 21 步后三色货车按读序正确并脱开机车', () => {
    let state = createGame(LEVEL_LOADING);
    LEVEL_LOADING.solution!.forEach((action, i) => {
      const r = dispatch(LEVEL_LOADING, state, action);
      if (!r.ok) throw new Error(`解法第 ${i + 1} 步失败: ${r.rejection?.code} ${r.rejection?.message}`);
      state = r.state;
    });
    const ev = evaluateGoals(LEVEL_LOADING, state);
    expect(ev.allOk).toBe(true);
    expect(state.won).toBe(true);
    const pos = (id: string) => {
      const v = state.vehicles.find((x) => x.id === id)!;
      const c = state.cells.find((c) => c.id === v.cellId)!;
      return [c.x, c.y];
    };
    expect(pos('load-red')).toEqual([9, 6]);
    expect(pos('load-blue')).toEqual([9, 7]);
    expect(pos('load-green')).toEqual([9, 8]);
    expect(pos('load-loco')).toEqual([9, 5]);
    expect(state.links).toHaveLength(2); // 原两条货车链连接；机车挂接已脱开
  });

  it('终点差异能逐格报告颜色不符与空位', () => {
    const state = createGame(LEVEL_LOADING);
    // 把红车直接挪到目标第 2 读格（通过构造状态），制造差异
    const red = state.vehicles.find((v) => v.id === 'load-red')!;
    red.cellId = 'cell-9-7';
    const ev = evaluateGoals(LEVEL_LOADING, state);
    expect(ev.allOk).toBe(false);
    const slot1 = ev.goals[0].slots[1];
    expect(slot1.status).toBe('wrong');
    expect(slot1.message).toContain('R1 红车');
    const slot0 = ev.goals[0].slots[0];
    expect(slot0.status).toBe('empty');
  });
});

describe('原子移动与道岔裁决', () => {
  it('一步移动整列所有车辆且动画载荷每节一格', () => {
    let state = createGame(LEVEL_SWITCH_SCENARIO);
    const r = dispatch(LEVEL_SWITCH_SCENARIO, state, { type: 'move', vehicleId: 'scn-loco', end: 'tail' });
    expect(r.ok).toBe(true);
    state = r.state;
    expect(state.lastMove?.moves).toHaveLength(4);
    for (const m of state.lastMove!.moves) {
      expect(Math.abs(m.tx - m.fx) + Math.abs(m.ty - m.fy)).toBe(1);
    }
    // 每辆车都换了格
    const cells = state.vehicles.map((v) => v.cellId);
    expect(new Set(cells).size).toBe(4);
  });

  it('道岔不相容时拒绝且状态不变', () => {
    const level = LEVEL_SWITCH_SCENARIO;
    let state = createGame(level);
    // 推进到倒回被拒的同一构型：先完成 5 步入岔 + 切 A + 1 步倒回
    for (let i = 0; i < 5; i++) {
      state = dispatch(level, state, { type: 'move', vehicleId: 'scn-loco', end: 'tail' }).state;
    }
    state = dispatch(level, state, { type: 'switch', cellId: 'cell-5-5' }).state;
    state = dispatch(level, state, { type: 'move', vehicleId: 'scn-loco', end: 'head' }).state;
    const snapshot = JSON.stringify(state.vehicles);
    const r = dispatch(level, state, { type: 'move', vehicleId: 'scn-loco', end: 'head' });
    expect(r.ok).toBe(false);
    expect(r.rejection?.code).toBe('SWITCH_INCOMPATIBLE');
    expect(JSON.stringify(r.state.vehicles)).toBe(snapshot);
  });

  it('占用道岔格禁止切岔，尾车离开后可切', () => {
    const level = LEVEL_SWITCH_SCENARIO;
    let state = createGame(level);
    // 第 4 步入岔后机车位于道岔格 (5,5)
    for (let i = 0; i < 4; i++) {
      state = dispatch(level, state, { type: 'move', vehicleId: 'scn-loco', end: 'tail' }).state;
    }
    expect(state.vehicles.find((v) => v.id === 'scn-loco')?.cellId).toBe('cell-5-5');
    const blocked = dispatch(level, state, { type: 'switch', cellId: 'cell-5-5' });
    expect(blocked.ok).toBe(false);
    expect(blocked.rejection?.code).toBe('SWITCH_OCCUPIED');
    // 第 5 步后道岔清空
    state = dispatch(level, state, { type: 'move', vehicleId: 'scn-loco', end: 'tail' }).state;
    expect(state.vehicles.some((v) => v.cellId === 'cell-5-5')).toBe(false);
    const ok = dispatch(level, state, { type: 'switch', cellId: 'cell-5-5' });
    expect(ok.ok).toBe(true);
  });

  it('planMove 对撞占用返回 OCCUPIED 且不产生映射', () => {
    const state = createGame(LEVEL_EX_COLLISION);
    let s2 = dispatch(LEVEL_EX_COLLISION, state, { type: 'move', vehicleId: 'col-loco', end: 'head' }).state;
    const plan = planMove(s2, 'col-loco', 'head');
    expect(plan.ok).toBe(false);
    if (!plan.ok) {
      expect(plan.code).toBe('OCCUPIED');
      expect(plan.cellId).toBe('cell-4-1');
    }
  });

  it('禁止跨空格：出口方向无相邻格时 NO_TRACK', () => {
    const level = {
      ...LEVEL_EX_COLLISION,
      id: 'test-gap',
      cells: [
        { id: 'cell-2-1', kind: 'plain' as const, x: 2, y: 1, ports: [3, 1] as [3, 1] },
      ],
      vehicles: [
        { id: 'l', kind: 'loco' as const, color: 'yellow' as const, label: 'L', cellId: 'cell-2-1', facing: 1 as const },
      ],
      links: [],
      goals: [],
    };
    const state = createGame(level);
    const r = dispatch(level, state, { type: 'move', vehicleId: 'l', end: 'head' });
    // 单车朝东：入口 W -> 出口 E，但 (3,1) 无格
    expect(r.ok).toBe(false);
    expect(r.rejection?.code).toBe('NO_TRACK');
  });
});

describe('挂接 / 脱钩规则', () => {
  it('两机车挂接被拒且不建连接', () => {
    const state = createGame(LEVEL_EX_TWO_LOCO);
    const r = dispatch(LEVEL_EX_TWO_LOCO, state, { type: 'couple', a: 'tl-a', b: 'tl-b' });
    expect(r.ok).toBe(false);
    expect(r.rejection?.code).toBe('TWO_LOCOMOTIVES');
    expect(r.state.links).toHaveLength(0);
  });

  it('脱空钩返回 NO_LINK；真实脱钩后链分裂且机车侧可动', () => {
    let state = createGame(LEVEL_EX_HOOK);
    const empty = dispatch(LEVEL_EX_HOOK, state, { type: 'uncouple', linkId: 'nope' });
    expect(empty.rejection?.code).toBe('NO_LINK');
    expect(empty.state.links).toHaveLength(1);
    const ok = dispatch(LEVEL_EX_HOOK, state, { type: 'uncouple', linkId: 'hook-link-1' });
    expect(ok.ok).toBe(true);
    state = ok.state;
    const g = buildChainGraph(state.vehicles, state.links);
    expect(g.chains).toHaveLength(2);
    expect(g.chainOf.get('hook-a')?.loco).toBeNull();
  });

  it('机车可挂接静止货车链并形成唯一有序链', () => {
    const state = createGame(LEVEL_LOADING);
    // 直接把机车放到 SW1、红车在 (5,4) 的构型（解法第 5 步后）
    const loco = state.vehicles.find((v) => v.id === 'load-loco')!;
    loco.cellId = 'cell-5-5';
    const r = dispatch(LEVEL_LOADING, state, { type: 'couple', a: 'load-loco', b: 'load-red' });
    expect(r.ok).toBe(true);
    const g = buildChainGraph(r.state.vehicles, r.state.links);
    const chain = g.chainOf.get('load-loco')!;
    expect(chain.ids).toEqual(['load-loco', 'load-red', 'load-blue', 'load-green']);
    expect(chain.loco?.id).toBe('load-loco');
  });

  it('不能挂接同一车列的两端（无环有序链）', () => {
    const state = createGame(LEVEL_SWITCH_SCENARIO);
    // S0 与 S3 同属一列；即使通过别的轨道相邻也拒绝 SAME_CHAIN
    const r = dispatch(LEVEL_SWITCH_SCENARIO, state, { type: 'couple', a: 'scn-loco', b: 'scn-w3' });
    expect(r.ok).toBe(false);
    expect(r.rejection?.code).toBe('COUPLE_SAME_CHAIN');
  });
});

describe('IndexedDB 持久化', () => {
  it('工程与运行态可保存并读回，跨岔路径完整', async () => {
    let state = createGame(LEVEL_SWITCH_SCENARIO);
    state = dispatch(LEVEL_SWITCH_SCENARIO, state, { type: 'move', vehicleId: 'scn-loco', end: 'tail' }).state;
    state = dispatch(LEVEL_SWITCH_SCENARIO, state, { type: 'move', vehicleId: 'scn-loco', end: 'tail' }).state;
    await idb.saveProject(LEVEL_SWITCH_SCENARIO);
    await idb.saveSession(state);
    const proj = await idb.loadProject('builtin-switch-scenario');
    const sess = await idb.loadSession('builtin-switch-scenario');
    expect(proj?.id).toBe('builtin-switch-scenario');
    expect(sess?.vehicles.map((v) => [v.id, v.cellId])).toEqual(
      state.vehicles.map((v) => [v.id, v.cellId]),
    );
    const g = buildChainGraph(sess!.vehicles, sess!.links);
    const path = g.chainOf.get('scn-loco')!.ids.map((id) => sess!.vehicles.find((v) => v.id === id)!.cellId);
    expect(path).toContain('cell-5-5');
    expect(path).toHaveLength(4);
    const list = await idb.listProjects();
    expect(list.some((l) => l.id === 'builtin-switch-scenario')).toBe(true);
    await idb.deleteProject('builtin-switch-scenario');
    await idb.deleteSession('builtin-switch-scenario');
  });
});
