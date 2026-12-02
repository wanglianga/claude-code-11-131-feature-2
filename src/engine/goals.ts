// 终点判定：按指定目标股道的读序逐格比对货车身份或颜色；机车不算货车。
import { GameState, GoalTrack, Level, Vehicle } from './types';
import { cellById } from './grid';

export type SlotStatus = 'ok' | 'empty' | 'loco' | 'wrong';

export interface SlotResult {
  goalId: string;
  goalName: string;
  index: number;
  cellId: string;
  x: number;
  y: number;
  expected: { match: 'color' | 'id'; value: string };
  actual: Vehicle | null;
  status: SlotStatus;
  message: string;
}

export interface GoalResult {
  goal: GoalTrack;
  slots: SlotResult[];
  ok: boolean;
  /** 读序上实际见到的货车（跳过/标记机车） */
  wagonReadSequence: Vehicle[];
}

export interface Evaluation {
  goals: GoalResult[];
  allOk: boolean;
  /** 不在任何目标股道格上的货车 */
  unparkedWagons: Vehicle[];
  /** 被机车占用的目标格 */
  locoOnGoal: Vehicle[];
}

export function evaluateGoals(level: Level, state: GameState): Evaluation {
  const goalCellSet = new Set<string>();
  for (const g of level.goals) for (const cid of g.cells) goalCellSet.add(cid);

  const goals: GoalResult[] = level.goals.map((goal) => {
    const slots: SlotResult[] = goal.cells.map((cellId, i) => {
      const cell = cellById(state.cells, cellId) ?? cellById(level.cells, cellId);
      const actual = state.vehicles.find((v) => v.cellId === cellId) ?? null;
      const expected = goal.expects[i] ?? { match: 'color' as const, value: '' };
      let status: SlotStatus;
      let message: string;
      if (!actual) {
        status = 'empty';
        message = `第 ${i + 1} 读格（${cell ? `(${cell.x},${cell.y})` : cellId}）为空，期望 ${expectText(expected)}`;
      } else if (actual.kind === 'loco') {
        status = 'loco';
        message = `第 ${i + 1} 读格被机车 ${actual.label} 占用；机车不算货车，请把机车移出目标股道`;
      } else if (
        (expected.match === 'color' && actual.color === expected.value) ||
        (expected.match === 'id' && actual.id === expected.value)
      ) {
        status = 'ok';
        message = `第 ${i + 1} 读格 ${actual.label} 符合期望（${expectText(expected)}）`;
      } else {
        status = 'wrong';
        message = `第 ${i + 1} 读格是 ${actual.label}（${actual.color}），期望 ${expectText(expected)}`;
      }
      return {
        goalId: goal.id,
        goalName: goal.name,
        index: i,
        cellId,
        x: cell?.x ?? -1,
        y: cell?.y ?? -1,
        expected,
        actual,
        status,
        message,
      };
    });
    const wagonReadSequence = slots
      .filter((s) => s.actual && s.actual.kind === 'wagon')
      .map((s) => s.actual!);
    return { goal, slots, ok: slots.every((s) => s.status === 'ok'), wagonReadSequence };
  });

  const unparkedWagons = state.vehicles.filter(
    (v) => v.kind === 'wagon' && !goalCellSet.has(v.cellId),
  );
  const locoOnGoal = state.vehicles.filter(
    (v) => v.kind === 'loco' && goalCellSet.has(v.cellId),
  );

  const slotsAllOk = goals.every((g) => g.ok);
  // 有关卡目标时：所有目标读格正确，且本关全部货车都已进入目标股道。
  const allOk =
    level.goals.length > 0 &&
    slotsAllOk &&
    unparkedWagons.length === 0 &&
    locoOnGoal.length === 0;

  return { goals, allOk, unparkedWagons, locoOnGoal };
}

export function expectText(e: { match: 'color' | 'id'; value: string }): string {
  if (e.match === 'id') return `车辆 ${e.value}`;
  const names: Record<string, string> = {
    red: '红色', orange: '橙色', yellow: '黄色', green: '绿色', cyan: '青色',
    blue: '蓝色', purple: '紫色', pink: '粉色', brown: '棕色', gray: '灰色', navy: '深蓝',
  };
  return `${names[e.value] ?? e.value}货车`;
}
