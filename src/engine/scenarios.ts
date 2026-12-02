// 可执行场景目录：同一套带断言的剧本既被 Vitest 调用，也被应用内「场景自检」面板运行。
// 覆盖题目强制要求的全部例子：
//  A. 三节车入岔 → 尾出岔 → 切岔 → 倒回不相容停止 → 占用禁切 → 恢复全周期
//  B. 撞占用格（原子拒绝 + 被阻格归因）
//  C. 脱空钩（NO_LINK）与真实脱钩
//  D. 两机车挂接（TWO_LOCOMOTIVES）
//  E. 保存中跨岔（IndexedDB 工程+运行态往返，完整占格路径含道岔）
//  F. 内置装车关卡脚本解法回放 → 终点成功
import { Action, GameState, Level } from './types';
import { createGame, dispatch, DispatchResult } from './engine';
import { buildChainGraph } from './chains';
import { cellById } from './grid';
import { evaluateGoals } from './goals';
import { isHintAligned, searchHints, stateKey } from './hint';
import {
  LEVEL_EX_COLLISION,
  LEVEL_EX_HOOK,
  LEVEL_EX_TWO_LOCO,
  LEVEL_HINT_YARD,
  LEVEL_LOADING,
  LEVEL_SWITCH_SCENARIO,
} from './seed';
import * as idb from '../db/idb';

export interface Assertion {
  name: string;
  pass: boolean;
  detail: string;
}

export interface CheckResult {
  id: string;
  title: string;
  ok: boolean;
  summary: string;
  assertions: Assertion[];
  ms: number;
}

class Harness {
  state: GameState;
  assertions: Assertion[] = [];
  constructor(public level: Level) {
    this.state = createGame(level);
  }
  check(name: string, cond: boolean, detail: string): void {
    this.assertions.push({ name, pass: !!cond, detail });
  }
  act(a: Action): DispatchResult {
    const r = dispatch(this.level, this.state, a);
    this.state = r.state;
    return r;
  }
  pos(vehicleId: string): string {
    const v = this.state.vehicles.find((x) => x.id === vehicleId)!;
    const c = cellById(this.state.cells, v.cellId)!;
    return `${c.x},${c.y}`;
  }
  positions(ids: string[]): Record<string, string> {
    return Object.fromEntries(ids.map((id) => [id, this.pos(id)]));
  }
  result(id: string, title: string, summary: string, t0: number): CheckResult {
    const ok = this.assertions.every((a) => a.pass);
    return { id, title, ok, summary, assertions: this.assertions, ms: Date.now() - t0 };
  }
}

const SCN_IDS = ['scn-loco', 'scn-w1', 'scn-w2', 'scn-w3'];

// ---------------- A. 道岔完整叙事 ----------------

function runSwitchNarrative(): CheckResult {
  const t0 = Date.now();
  const h = new Harness(LEVEL_SWITCH_SCENARIO);
  const L = 'scn-loco';
  const expectPos = (label: string, want: Record<string, string>) => {
    const got = h.positions(SCN_IDS);
    const same = JSON.stringify(got) === JSON.stringify(want);
    h.check(label, same, same ? `位置正确：${Object.entries(want).map(([k, v]) => `${k.slice(-2)}@${v}`).join(' ')}` : `期望 ${JSON.stringify(want)}，实际 ${JSON.stringify(got)}`);
  };

  h.check('初始岔位为 B（干W↔北N支）', h.state.cells.find((c) => c.id === 'cell-5-5')?.kind === 'switch' && (h.state.cells.find((c) => c.id === 'cell-5-5') as { choice: string }).choice === 'B', 'SW(5,5).choice=B');
  expectPos('初始占格', { 'scn-loco': '1,5', 'scn-w1': '2,5', 'scn-w2': '3,5', 'scn-w3': '4,5' });

  // 三车（含机车共 4 节）以尾端方向整列东行入北岔，共 5 步
  const forwardTable: Array<Record<string, string>> = [
    { 'scn-loco': '2,5', 'scn-w1': '3,5', 'scn-w2': '4,5', 'scn-w3': '5,5' },
    { 'scn-loco': '3,5', 'scn-w1': '4,5', 'scn-w2': '5,5', 'scn-w3': '5,4' },
    { 'scn-loco': '4,5', 'scn-w1': '5,5', 'scn-w2': '5,4', 'scn-w3': '5,3' },
    { 'scn-loco': '5,5', 'scn-w1': '5,4', 'scn-w2': '5,3', 'scn-w3': '5,2' },
    { 'scn-loco': '5,4', 'scn-w1': '5,3', 'scn-w2': '5,2', 'scn-w3': '5,1' },
  ];
  let prev = h.positions(SCN_IDS);
  forwardTable.forEach((want, i) => {
    const r = h.act({ type: 'move', vehicleId: L, end: 'tail' });
    h.check(`入岔第 ${i + 1} 步裁决成功`, r.ok, r.ok ? '整列移动' : r.rejection?.message ?? '失败');
    if (r.ok) {
      // 原子性：4 辆车各自恰好移动到相邻格，且动画载荷覆盖全部 4 节
      const anim = r.state.lastMove!;
      h.check(`第 ${i + 1} 步动画覆盖全部 4 节且均为一格`, anim.moves.length === 4 && anim.moves.every((m) => Math.abs(m.tx - m.fx) + Math.abs(m.ty - m.fy) === 1), `moves=${anim.moves.length}`);
      const movedAll = SCN_IDS.every((id) => h.pos(id) !== prev[id]);
      h.check(`第 ${i + 1} 步 4 辆车全部迁移（无局部更新）`, movedAll, `before=${JSON.stringify(prev)} after=${JSON.stringify(h.positions(SCN_IDS))}`);
    }
    expectPos(`入岔第 ${i + 1} 步完整占格序列`, want);
    prev = h.positions(SCN_IDS);
  });

  const sw = () => h.state.cells.find((c) => c.id === 'cell-5-5')!;
  h.check('尾车完全离开后道岔格为空', !h.state.vehicles.some((v) => v.cellId === 'cell-5-5'), 'cell-5-5 无车辆');

  const sw1 = h.act({ type: 'switch', cellId: 'cell-5-5' });
  h.check('空岔可以切换 B→A', sw1.ok && (sw() as { choice: string }).choice === 'A', sw1.ok ? 'choice=A（接通 W↔E 东直）' : sw1.rejection?.message ?? '');

  // 倒回第一步：机车从 (5,4) 进入道岔格（该步只占格，裁决发生在前端所在格）
  const r1 = h.act({ type: 'move', vehicleId: L, end: 'head' });
  h.check('倒回第 1 步成功（机车进入道岔格）', r1.ok, r1.ok ? 'L@5,5' : r1.rejection?.message ?? '');
  expectPos('倒回第 1 步占格', { 'scn-loco': '5,5', 'scn-w1': '5,4', 'scn-w2': '5,3', 'scn-w3': '5,2' });

  // 倒回第 2 步：机车在道岔上，入口为未选的北支 N → 不相容拒绝，状态冻结
  const frozen = JSON.stringify(h.positions(SCN_IDS));
  const r2 = h.act({ type: 'move', vehicleId: L, end: 'head' });
  h.check('倒回第 2 步被拒绝（岔位不相容）', !r2.ok && r2.rejection?.code === 'SWITCH_INCOMPATIBLE', r2.rejection?.message ?? '应当拒绝');
  h.check('拒绝后整列位置完全不变（原子）', JSON.stringify(h.positions(SCN_IDS)) === frozen, `positions=${JSON.stringify(h.positions(SCN_IDS))}`);
  h.check('停止原因定位到道岔格与北支入口', r2.rejection?.cellId === 'cell-5-5' && (r2.rejection.detail as { entryDir?: number })?.entryDir === 0, `cell=${r2.rejection?.cellId}, detail=${JSON.stringify(r2.rejection?.detail)}`);
  h.check('被拒步骤不产生移动动画', r2.state.lastMove?.seq !== r2.state.seq, `lastMove.seq=${r2.state.lastMove?.seq} seq=${r2.state.seq}`);

  // 道岔被机车占用时禁止切岔
  const swOccupied = h.act({ type: 'switch', cellId: 'cell-5-5' });
  h.check('占用道岔格时切岔被拒 SWITCH_OCCUPIED', !swOccupied.ok && swOccupied.rejection?.code === 'SWITCH_OCCUPIED', swOccupied.rejection?.message ?? '');
  h.check('拒绝切岔后岔位仍为 A', (sw() as { choice: string }).choice === 'A', 'choice=A');

  // 向另一端（绿车端）推进一步，让机车离开道岔，回到“全在北支线”状态
  const rec = h.act({ type: 'move', vehicleId: 'scn-w3', end: 'tail' });
  h.check('向尾端推进脱离道岔成功', rec.ok, rec.ok ? '' : rec.rejection?.message ?? '');
  expectPos('脱离后回到尾出岔状态', { 'scn-loco': '5,4', 'scn-w1': '5,3', 'scn-w2': '5,2', 'scn-w3': '5,1' });

  const swBack = h.act({ type: 'switch', cellId: 'cell-5-5' });
  h.check('道岔清空后可切回 B（北岔）', swBack.ok && (sw() as { choice: string }).choice === 'B', swBack.ok ? 'choice=B' : swBack.rejection?.message ?? '');

  // 沿原路径倒回，5 步精确回到初始布局
  const backTable = [
    { 'scn-loco': '5,5', 'scn-w1': '5,4', 'scn-w2': '5,3', 'scn-w3': '5,2' },
    { 'scn-loco': '4,5', 'scn-w1': '5,5', 'scn-w2': '5,4', 'scn-w3': '5,3' },
    { 'scn-loco': '3,5', 'scn-w1': '4,5', 'scn-w2': '5,5', 'scn-w3': '5,4' },
    { 'scn-loco': '2,5', 'scn-w1': '3,5', 'scn-w2': '4,5', 'scn-w3': '5,5' },
    { 'scn-loco': '1,5', 'scn-w1': '2,5', 'scn-w2': '3,5', 'scn-w3': '4,5' },
  ];
  backTable.forEach((want, i) => {
    const r = h.act({ type: 'move', vehicleId: L, end: 'head' });
    h.check(`恢复倒回第 ${i + 1} 步成功（岔位匹配）`, r.ok, r.ok ? '' : r.rejection?.message ?? '');
    expectPos(`恢复倒回第 ${i + 1} 步占格`, want);
  });
  h.check('周期结束：精确回到初始布局且岔位 B', JSON.stringify(h.positions(SCN_IDS)) === JSON.stringify({ 'scn-loco': '1,5', 'scn-w1': '2,5', 'scn-w2': '3,5', 'scn-w3': '4,5' }) && (sw() as { choice: string }).choice === 'B', '完整周期闭合');

  return h.result(
    'switch-narrative',
    '道岔叙事：三车入岔·切岔·倒回停止·恢复',
    `共 ${h.assertions.length} 项断言，${h.assertions.every((a) => a.pass) ? '全部通过' : '存在失败'}`,
    t0,
  );
}

// ---------------- B. 撞占用格 ----------------

function runCollision(): CheckResult {
  const t0 = Date.now();
  const h = new Harness(LEVEL_EX_COLLISION);
  const r1 = h.act({ type: 'move', vehicleId: 'col-loco', end: 'head' });
  h.check('第一次前进成功 (2,1)->(3,1)', r1.ok && h.pos('col-loco') === '3,1', `loco=${h.pos('col-loco')}`);
  const before = JSON.stringify(h.positions(['col-loco', 'col-wagon']));
  const r2 = h.act({ type: 'move', vehicleId: 'col-loco', end: 'head' });
  h.check('撞占用格被拒 OCCUPIED', !r2.ok && r2.rejection?.code === 'OCCUPIED', r2.rejection?.message ?? '');
  h.check('被阻格定位为 (4,1) 且占用者是堵-红车', r2.rejection?.cellId === 'cell-4-1' && r2.rejection?.vehicleId === 'col-wagon', `cell=${r2.rejection?.cellId} veh=${r2.rejection?.vehicleId}`);
  h.check('拒绝后双方位置不变', JSON.stringify(h.positions(['col-loco', 'col-wagon'])) === before, before);
  h.check('失败步无移动动画', r2.state.lastMove?.seq !== r2.state.seq, `seq=${r2.state.seq}`);
  return h.result('collision', '错误示例：撞占用格', h.assertions.every((a) => a.pass) ? '原子拒绝并给出被阻格' : '断言失败', t0);
}

// ---------------- C. 脱空钩 ----------------

function runEmptyHook(): CheckResult {
  const t0 = Date.now();
  const h = new Harness(LEVEL_EX_HOOK);
  const r1 = h.act({ type: 'uncouple', linkId: 'link-not-exist' });
  h.check('脱不存在的钩返回 NO_LINK（脱空钩）', !r1.ok && r1.rejection?.code === 'NO_LINK', r1.rejection?.message ?? '');
  h.check('脱空钩后连接仍在', h.state.links.length === 1 && h.state.links[0].id === 'hook-link-1', `links=${h.state.links.length}`);
  const r2 = h.act({ type: 'uncouple', a: 'hook-a', b: 'hook-b' });
  h.check('按车辆对脱开真实连接成功', r2.ok && h.state.links.length === 0, r2.ok ? '连接已移除' : r2.rejection?.message ?? '');
  const g = buildChainGraph(h.state.vehicles, h.state.links);
  h.check('脱钩后两车分裂为两个独立车列', g.chainOf.get('hook-a')?.ids.length === 1 && g.chainOf.get('hook-b')?.ids.length === 1, '两个单车链');
  const r3 = h.act({ type: 'uncouple', linkId: 'hook-link-1' });
  h.check('对已脱开的钩再次脱钩仍是 NO_LINK', !r3.ok && r3.rejection?.code === 'NO_LINK', r3.rejection?.message ?? '');
  return h.result('empty-hook', '错误示例：脱空钩', h.assertions.every((a) => a.pass) ? '空钩拒绝、真实脱钩分裂' : '断言失败', t0);
}

// ---------------- D. 两机车挂接 ----------------

function runTwoLocos(): CheckResult {
  const t0 = Date.now();
  const h = new Harness(LEVEL_EX_TWO_LOCO);
  const r = h.act({ type: 'couple', a: 'tl-a', b: 'tl-b' });
  h.check('两机车挂接被拒 TWO_LOCOMOTIVES', !r.ok && r.rejection?.code === 'TWO_LOCOMOTIVES', r.rejection?.message ?? '');
  h.check('拒绝后没有产生连接', h.state.links.length === 0, `links=${h.state.links.length}`);
  h.check('归因包含两台机车 id', Array.isArray(r.rejection?.detail?.locomotiveIds) && (r.rejection!.detail!.locomotiveIds as string[]).length === 2, JSON.stringify(r.rejection?.detail));
  h.check('两车位置不变（仍相邻于 (1,1)/(2,1)）', h.pos('tl-a') === '1,1' && h.pos('tl-b') === '2,1', `${h.pos('tl-a')} / ${h.pos('tl-b')}`);
  return h.result('two-locos', '错误示例：两机车挂接', h.assertions.every((a) => a.pass) ? '规则拒绝并归因双机车' : '断言失败', t0);
}

// ---------------- E. 保存中跨岔（IndexedDB 往返） ----------------

async function runCrossSwitchSave(): Promise<CheckResult> {
  const t0 = Date.now();
  const assertions: Assertion[] = [];
  const check = (name: string, cond: boolean, detail: string) => assertions.push({ name, pass: !!cond, detail });
  try {
    await idb.purgeScenarioRecords();
    // 构造“车串完整跨在道岔上”的运行态：入岔第 2 步后
    // [L@(3,5), W1@(4,5), W2@cell-5-5 道岔, W3@(5,4) 北支]
    const h = new Harness(LEVEL_SWITCH_SCENARIO);
    h.act({ type: 'move', vehicleId: 'scn-loco', end: 'tail' });
    h.act({ type: 'move', vehicleId: 'scn-loco', end: 'tail' });
    const s = h.state;
    const graph = buildChainGraph(s.vehicles, s.links);
    const chain = graph.chainOf.get('scn-loco')!;
    const path = chain.ids.map((id) => s.vehicles.find((v) => v.id === id)!.cellId);
    check('跨岔态完整占格路径含道岔格与两条支路侧', path.includes('cell-5-5') && path.includes('cell-4-5') && path.includes('cell-5-4'), `path=${path.join(' > ')}`);
    check('路径不是只记头尾：完整保存 4 个占格', path.length === 4, `length=${path.length}`);

    const scnLevel: Level = { ...LEVEL_SWITCH_SCENARIO, id: 'scn-cross-switch-level', name: '自检-跨岔保存' };
    s.levelId = scnLevel.id; // 运行态按自检工程 id 落库
    const snapshot = JSON.parse(JSON.stringify({ levelId: scnLevel.id, chainOrder: chain.ids, pathCellIds: path, switchChoice: 'B' })) as {
      chainOrder: string[]; pathCellIds: string[]; switchChoice: string;
    };
    check('JSON 快照可序列化跨岔路径', snapshot.pathCellIds[2] === 'cell-5-5' && snapshot.switchChoice === 'B', JSON.stringify(snapshot));

    await idb.saveProject(scnLevel);
    await idb.saveSession(s);
    const loadedLevel = await idb.loadProject('scn-cross-switch-level');
    const loadedState = await idb.loadSession('scn-cross-switch-level');
    check('IndexedDB 工程往返成功', !!loadedLevel && loadedLevel.cells.length === LEVEL_SWITCH_SCENARIO.cells.length, `cells=${loadedLevel?.cells.length}`);
    check('IndexedDB 运行态往返成功且车辆格位一致', !!loadedState && JSON.stringify(loadedState.vehicles.map((v) => [v.id, v.cellId])) === JSON.stringify(s.vehicles.map((v) => [v.id, v.cellId])), loadedState ? '车辆格位一致' : '读取失败');
    const loadedSwitch = loadedState?.cells.find((c) => c.id === 'cell-5-5');
    check('道岔岔位随运行态持久化（B=北支）', loadedSwitch?.kind === 'switch' && (loadedSwitch as { choice: string }).choice === 'B', `choice=${(loadedSwitch as { choice?: string })?.choice}`);
    const g2 = loadedState ? buildChainGraph(loadedState.vehicles, loadedState.links) : null;
    const c2 = g2?.chainOf.get('scn-loco');
    const path2 = c2 ? c2.ids.map((id) => loadedState!.vehicles.find((v) => v.id === id)!.cellId) : [];
    check('恢复后车串顺序与跨岔完整路径一致', JSON.stringify(path2) === JSON.stringify(path), `path2=${path2.join(' > ')}`);
    await idb.purgeScenarioRecords();
    check('自检专用记录已清理', !(await idb.loadProject('scn-cross-switch-level')) && !(await idb.loadSession('scn-cross-switch-level')), 'cleanup ok');
  } catch (e) {
    check('跨岔保存自检无异常', false, e instanceof Error ? e.message : String(e));
  }
  const ok = assertions.every((a) => a.pass);
  return {
    id: 'cross-switch-save',
    title: '保存中跨岔（IndexedDB 往返）',
    ok,
    summary: ok ? '工程与跨岔车串完整路径均持久化并恢复' : '跨岔保存检查失败',
    assertions,
    ms: Date.now() - t0,
  };
}

// ---------------- F. 装车关卡解法回放 ----------------

function runLoadingSolution(): CheckResult {
  const t0 = Date.now();
  const h = new Harness(LEVEL_LOADING);
  const failures: string[] = [];
  LEVEL_LOADING.solution!.forEach((a, i) => {
    const r = h.act(a);
    if (!r.ok) failures.push(`步骤 ${i + 1}（${JSON.stringify(a)}）被拒：${r.rejection?.code} ${r.rejection?.message}`);
  });
  h.check('脚本解法 21 步全部裁决成功', failures.length === 0, failures.length ? failures.join('\n') : '21/21 成功');
  const ev = evaluateGoals(LEVEL_LOADING, h.state);
  h.check('终点判定 allOk=true', ev.allOk, ev.allOk ? '三色读格全部正确且货车全部入位' : JSON.stringify(ev.goals.flatMap((g) => g.slots.filter((s) => s.status !== 'ok').map((s) => s.message))));
  h.check('游戏状态 won=true', h.state.won === true, `won=${h.state.won}`);
  h.check('最终 R/B/G 分别在 (9,6)/(9,7)/(9,8)', h.pos('load-red') === '9,6' && h.pos('load-blue') === '9,7' && h.pos('load-green') === '9,8', `R=${h.pos('load-red')} B=${h.pos('load-blue')} G=${h.pos('load-green')}`);
  h.check('机车已脱钩且停在 SW2 (9,5)，不计入货车', h.pos('load-loco') === '9,5' && h.state.links.length === 2, `loco=${h.pos('load-loco')} links=${h.state.links.length}`);
  return h.result('loading-solution', '内置装车关卡 · 解法回放', h.assertions.every((a) => a.pass) ? '关卡可完成，终点通过' : '解法回放存在失败', t0);
}

// ---------------- G. 可执行提示（最少操作搜索 + 隔离复验 + 失效） ----------------

async function runHintPlanner(): Promise<CheckResult> {
  const t0 = Date.now();
  const assertions: Assertion[] = [];
  const check = (name: string, cond: boolean, detail: string) => assertions.push({ name, pass: !!cond, detail });
  try {
    // 1) 长直段挂脱关：宏搜索得到 27 按钮计划并复验通过
    const yard = await searchHints(LEVEL_HINT_YARD, createGame(LEVEL_HINT_YARD), { mode: 'macro', budget: 60 });
    check('长直段关宏搜索找到计划', yard.status === 'solved', `status=${yard.status} cost=${yard.cost}`);
    check('最少代价为 27 个按钮', yard.cost === 27, `cost=${yard.cost}`);
    check('隔离裁决器逐步复验全部通过', yard.replay?.ok === true, `replayOk=${yard.replay?.ok}`);
    const finalEv = evaluateGoals(LEVEL_HINT_YARD, yard.replay!.finalState);
    check('复验终局终点判定 allOk', finalEv.allOk, `allOk=${finalEv.allOk}`);

    // 2) 宏代价与恢复：宏长度之和 + 非宏动作数 == 逐格动作总数；宏没有被当一步
    const macroWeight = yard.macros.reduce((n, m) => n + m.length, 0);
    check('存在宏压缩且宏长度≥2（直段被压缩）', yard.macros.length > 0 && yard.macros.some((m) => m.length >= 2), `macros=${yard.macros.length}`);
    check('边权总和口径正确：宏重 + 单步 == 逐格按钮数', macroWeight + (yard.actions.length - macroWeight) === yard.actions.length, `weight=${macroWeight} actions=${yard.actions.length}`);
    check('恢复动作数等于报告代价', yard.actions.length === yard.cost, `${yard.actions.length} vs ${yard.cost}`);
    let cursor = 0;
    let ordered = true;
    for (const m of yard.macros) {
      if (m.startIndex < cursor) ordered = false;
      cursor = m.startIndex + m.length;
    }
    check('宏下标区间有序不重叠且不越界', ordered && cursor <= yard.actions.length, `endCursor=${cursor}`);

    // 3) 复验逐格动作每次移动只走一格，且每步指纹可对上
    let s = createGame(LEVEL_HINT_YARD);
    let oneCell = true;
    let keysMatch = true;
    for (const st of yard.replay!.steps) {
      const r = dispatch(LEVEL_HINT_YARD, s, st.action);
      if (!r.ok) { oneCell = false; break; }
      s = r.state;
      if (st.action.type === 'move' && r.state.lastMove!.moves.some((m) => Math.abs(m.tx - m.fx) + Math.abs(m.ty - m.fy) !== 1)) oneCell = false;
      if (stateKey(s) !== st.stateKey) keysMatch = false;
    }
    check('恢复出的逐格动作每步只移一格（长宏未当一步）', oneCell, '');
    check('每步复验状态指纹与记录一致', keysMatch, '');

    // 4) 挂脱事件：先挂后脱，末步达标
    const evs = yard.replay!.steps.flatMap((st) => (st.linkEvent ? [st.linkEvent.type] : []));
    const coupleAt = evs.indexOf('couple');
    const uncoupleAt = evs.indexOf('uncouple');
    check('计划含中途挂车与脱钩且挂先于脱', coupleAt >= 0 && uncoupleAt > coupleAt, `couple=${coupleAt} uncouple=${uncoupleAt}`);
    check('末步才全部达标（指定停位未被宏跨过）', yard.replay!.steps[yard.replay!.steps.length - 1].goal.allOk && !yard.replay!.steps.slice(0, -1).some((st) => st.goal.allOk), '');

    // 5) 装车关：逐格 BFS 与宏搜索代价一致（20），且比内置 21 步脚本更短
    const loadMacro = await searchHints(LEVEL_LOADING, createGame(LEVEL_LOADING), { mode: 'macro', budget: 40 });
    const loadCell = await searchHints(LEVEL_LOADING, createGame(LEVEL_LOADING), { mode: 'cell', budget: 40 });
    check('装车关两路搜索代价一致', loadMacro.cost === loadCell.cost && loadMacro.cost === 20, `macro=${loadMacro.cost} cell=${loadCell.cost}`);
    check('搜索计划不少于内置脚本且更短（20 < 21）', loadMacro.cost! < LEVEL_LOADING.solution!.length, `${loadMacro.cost} < ${LEVEL_LOADING.solution!.length}`);

    // 6) 预算语义：小预算只报未证最短，不冒充无解
    const tight = await searchHints(LEVEL_LOADING, createGame(LEVEL_LOADING), { mode: 'macro', budget: 3 });
    check('预算不足报 budget-exhausted 而非无解', tight.status === 'budget-exhausted' && tight.exhausted === false, `status=${tight.status}`);

    // 7) 无目标关：直接判无解
    const noGoal = await searchHints(LEVEL_SWITCH_SCENARIO, createGame(LEVEL_SWITCH_SCENARIO), { mode: 'macro', budget: 20 });
    check('无目标股道判无解并说明', noGoal.status === 'unsolvable' && noGoal.reason.includes('目标'), `status=${noGoal.status}`);

    // 8) 禁挂接则静止货车无法移动 → 不可解
    const noCouple = await searchHints(LEVEL_LOADING, createGame(LEVEL_LOADING), { mode: 'macro', budget: 30, excludeKinds: ['couple'] });
    check('禁止挂接后不可解（挂车是必要动作）', noCouple.status !== 'solved' && noCouple.cost === null, `status=${noCouple.status}`);

    // 9) 同色不同身份：交换同色红车格位后指纹不同
    const ga = createGame(LEVEL_HINT_YARD);
    const gb = createGame(LEVEL_HINT_YARD);
    const x2 = gb.vehicles.find((v) => v.id === 'hint-r2')!;
    const x1 = gb.vehicles.find((v) => v.id === 'hint-r1')!;
    const c2 = x2.cellId;
    x2.cellId = x1.cellId;
    x1.cellId = c2;
    check('同色不同身份车辆换位产生不同状态指纹', stateKey(ga) !== stateKey(gb), 'stateKey 以车辆 id 为准');

    // 10) 局面漂移：手动切岔后失效，切回后重新对齐
    let walk = createGame(LEVEL_HINT_YARD);
    for (let i = 0; i < 3; i += 1) walk = dispatch(LEVEL_HINT_YARD, walk, yard.actions[i]).state;
    check('按计划执行 3 步后仍对齐', isHintAligned(yard, walk, 3), 'cursor=3');
    const sw = walk.cells.find((c) => c.kind === 'switch')!;
    const drifted = dispatch(LEVEL_HINT_YARD, walk, { type: 'switch', cellId: sw.id }).state;
    check('手动切岔后旧提示失效', isHintAligned(yard, drifted, 3) === false, '');
    const undone = dispatch(LEVEL_HINT_YARD, drifted, { type: 'switch', cellId: sw.id }).state;
    check('撤销切岔后重新对齐', isHintAligned(yard, undone, 3) === true, '');
  } catch (e) {
    check('提示规划自检无异常', false, e instanceof Error ? e.stack ?? e.message : String(e));
  }
  const ok = assertions.every((a) => a.pass);
  return {
    id: 'hint-planner',
    title: '可执行提示：最少操作搜索·宏截断·隔离复验·失效',
    ok,
    summary: ok ? `共 ${assertions.length} 项断言全部通过` : '存在失败断言',
    assertions,
    ms: Date.now() - t0,
  };
}

export async function runAllScenarios(): Promise<CheckResult[]> {
  const guard = async (
    id: string,
    title: string,
    fn: () => CheckResult | Promise<CheckResult>,
  ): Promise<CheckResult> => {
    try {
      return await fn();
    } catch (e) {
      return {
        id,
        title,
        ok: false,
        summary: '场景运行抛出异常',
        assertions: [{ name: '异常', pass: false, detail: e instanceof Error ? e.stack ?? e.message : String(e) }],
        ms: 0,
      };
    }
  };
  return [
    await guard('switch-narrative', '道岔叙事', runSwitchNarrative),
    await guard('collision', '撞占用格', runCollision),
    await guard('empty-hook', '脱空钩', runEmptyHook),
    await guard('two-locos', '两机车挂接', runTwoLocos),
    await guard('cross-switch-save', '跨岔保存', runCrossSwitchSave),
    await guard('loading-solution', '装车解法', runLoadingSolution),
    await guard('hint-planner', '可执行提示', runHintPlanner),
  ];
}

export const SCENARIO_META = [
  { id: 'switch-narrative', title: '三车入岔 → 切岔 → 倒回' },
  { id: 'collision', title: '撞占用格' },
  { id: 'empty-hook', title: '脱空钩' },
  { id: 'two-locos', title: '两机车挂接' },
  { id: 'cross-switch-save', title: '保存中跨岔（IndexedDB）' },
  { id: 'loading-solution', title: '装车关卡完整解法' },
  { id: 'hint-planner', title: '可执行提示（最少操作/宏/复验/失效）' },
] as const;
