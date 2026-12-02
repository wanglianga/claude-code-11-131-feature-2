// 轨道格几何：端口、相邻连接、道岔接通与出口裁决
import {
  Cell,
  Dir,
  SwitchCell,
  DIR_VEC,
  opposite,
  coordKey,
} from './types';

export type CellIndex = Map<string, Cell>; // coordKey(x,y) -> cell

export function buildCellIndex(cells: Cell[]): CellIndex {
  const m: CellIndex = new Map();
  for (const c of cells) m.set(coordKey(c.x, c.y), c);
  return m;
}

export function cellById(cells: Cell[], id: string): Cell | undefined {
  return cells.find((c) => c.id === id);
}

/** 一格上声明的全部端口方向 */
export function portsOf(c: Cell): Dir[] {
  if (c.kind === 'plain') return [c.ports[0], c.ports[1]];
  if (c.kind === 'switch') return [c.trunk, c.branchA, c.branchB];
  return [c.port];
}

/** 道岔当前接通的一对端口：干端 + 所选支端 */
export function activePair(c: SwitchCell): [Dir, Dir] {
  return [c.trunk, c.choice === 'A' ? c.branchA : c.branchB];
}

export function activeBranch(c: SwitchCell): Dir {
  return c.choice === 'A' ? c.branchA : c.branchB;
}

/**
 * 端口只与相邻格的相反端相连，禁止跨空格。
 * 返回从 c 沿 dir 方向实际接通的相邻格（要求本格与邻格在对应方向都有端口）。
 */
export function geometricConnection(
  index: CellIndex,
  c: Cell,
  dir: Dir,
): { cell: Cell; port: Dir } | null {
  if (!portsOf(c).includes(dir)) return null;
  const v = DIR_VEC[dir];
  const neighbor = index.get(coordKey(c.x + v.dx, c.y + v.dy));
  if (!neighbor) return null;
  const facing = opposite(dir);
  if (!portsOf(neighbor).includes(facing)) return null;
  return { cell: neighbor, port: facing };
}

/**
 * 最前端按入口端口与当前岔位确定唯一出口。
 * - 普通格：入口是两端之一，出口即另一端；
 * - 车挡格：唯一端口即入口，无出口（死路）；
 * - 道岔：入口为干端则出口为所选支端；入口为所选支端则出口为干端；
 *   入口为未选支端则不相容，返回 null（倒车进岔不符合当时岔位）。
 */
export function resolveExit(c: Cell, entry: Dir): Dir | null {
  if (c.kind === 'plain') {
    const [p0, p1] = c.ports;
    if (entry === p0) return p1;
    if (entry === p1) return p0;
    return null;
  }
  if (c.kind === 'buffer') {
    return entry === c.port ? null : null;
  }
  const [trunk, branch] = activePair(c);
  if (entry === trunk) return branch;
  if (entry === branch) return trunk;
  return null;
}

/** 两格是否通过一条相邻轨道连接（端口相对） */
export function cellsConnected(index: CellIndex, a: Cell, b: Cell): boolean {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  const dir =
    dx === 0 && dy === -1 ? 0 : dx === 1 && dy === 0 ? 1 : dx === 0 && dy === 1 ? 2 : dx === -1 && dy === 0 ? 3 : null;
  if (dir === null) return false;
  const conn = geometricConnection(index, a, dir);
  return !!conn && conn.cell.id === b.id;
}

/** 道岔形态的一组可循环配置（编辑器用）：干端固定时轮换两支端组合 */
export const SWITCH_PRESETS: Array<{ trunk: Dir; branchA: Dir; branchB: Dir; label: string }> = [
  { trunk: 3, branchA: 1, branchB: 0, label: '西干 · 东直 / 北岔' },
  { trunk: 3, branchA: 1, branchB: 2, label: '西干 · 东直 / 南岔' },
  { trunk: 1, branchA: 3, branchB: 0, label: '东干 · 西直 / 北岔' },
  { trunk: 1, branchA: 3, branchB: 2, label: '东干 · 西直 / 南岔' },
  { trunk: 0, branchA: 2, branchB: 1, label: '北干 · 南直 / 东岔' },
  { trunk: 0, branchA: 2, branchB: 3, label: '北干 · 南直 / 西岔' },
  { trunk: 2, branchA: 0, branchB: 1, label: '南干 · 北直 / 东岔' },
  { trunk: 2, branchA: 0, branchB: 3, label: '南干 · 北直 / 西岔' },
];

export const PLAIN_PRESETS: Array<{ ports: [Dir, Dir]; label: string }> = [
  { ports: [3, 1], label: '直线 · 横' },
  { ports: [0, 2], label: '直线 · 竖' },
  { ports: [3, 0], label: '弯轨 · 西北' },
  { ports: [0, 1], label: '弯轨 · 东北' },
  { ports: [1, 2], label: '弯轨 · 东南' },
  { ports: [2, 3], label: '弯轨 · 西南' },
];
