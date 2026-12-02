// 编辑器工程变更：所有函数返回新的 Level（不可变更新），并尽量给出可展示的错误。
import {
  Cell,
  ColorId,
  Dir,
  ExpectSpec,
  Level,
  Link,
  Vehicle,
  VehicleKind,
  COLORS,
  cellCoordId,
} from '../engine/types';
import { checkCouple, uid } from '../engine/engine';
import { buildChainGraph } from '../engine/chains';

export type EditorTool =
  | 'select'
  | 'track'
  | 'switch'
  | 'buffer'
  | 'loco'
  | 'wagon'
  | 'link'
  | 'unlink'
  | 'goal'
  | 'erase';

export type PaintPiece =
  | { kind: 'plain'; ports: [Dir, Dir] }
  | { kind: 'switch'; trunk: Dir; branchA: Dir; branchB: Dir; choice: 'A' | 'B' }
  | { kind: 'buffer'; port: Dir };

export interface OpResult {
  doc: Level;
  error?: string;
}

const touch = (doc: Level): Level => ({ ...doc, updatedAt: Date.now() });

export function findCellAt(doc: Level, x: number, y: number): Cell | undefined {
  return doc.cells.find((c) => c.x === x && c.y === y);
}

/** 在坐标处绘制/替换轨道格（id 固定为坐标 id，替换不会使车辆/目标引用悬空） */
export function paintCell(doc: Level, x: number, y: number, piece: PaintPiece): Level {
  if (x < 0 || y < 0 || x >= doc.width || y >= doc.height) return doc;
  const id = cellCoordId(x, y);
  let cell: Cell;
  if (piece.kind === 'plain') cell = { id, kind: 'plain', x, y, ports: piece.ports };
  else if (piece.kind === 'switch') cell = { id, x, y, ...piece };
  else cell = { id, kind: 'buffer', x, y, port: piece.port };

  const existingIdx = doc.cells.findIndex((c) => c.id === id);
  const cells =
    existingIdx >= 0
      ? doc.cells.map((c, i) => (i === existingIdx ? cell : c))
      : [...doc.cells, cell];
  return touch({ ...doc, cells });
}

/** 删除坐标格，并级联删除其上车辆、相关连接与目标读格引用 */
export function eraseAt(doc: Level, x: number, y: number): Level {
  const id = cellCoordId(x, y);
  if (!doc.cells.some((c) => c.id === id)) return doc;
  const removedVehicles = doc.vehicles.filter((v) => v.cellId === id).map((v) => v.id);
  const vehicles = doc.vehicles.filter((v) => v.cellId !== id);
  const links = doc.links.filter(
    (l) => !removedVehicles.includes(l.a) && !removedVehicles.includes(l.b),
  );
  const goals = doc.goals.map((g) => {
    const idx = g.cells.indexOf(id);
    if (idx < 0) return g;
    const cells = g.cells.filter((_, i) => i !== idx);
    const expects = g.expects.filter((_, i) => i !== idx);
    return { ...g, cells, expects };
  });
  return touch({ ...doc, cells: doc.cells.filter((c) => c.id !== id), vehicles, links, goals });
}

function defaultFacingFor(cell: Cell): Dir {
  const ports = cell.kind === 'switch' ? [cell.trunk, cell.branchA, cell.branchB] : cell.kind === 'buffer' ? [cell.port] : cell.ports;
  if (ports.includes(1)) return 1;
  if (ports.includes(2)) return 2;
  if (ports.includes(0)) return 0;
  return 3;
}

export function addVehicle(doc: Level, kind: VehicleKind, color: ColorId, x: number, y: number): OpResult {
  const cell = findCellAt(doc, x, y);
  if (!cell) return { doc, error: `(${x},${y}) 没有轨道格，请先画轨道` };
  const cid = cell.id;
  if (doc.vehicles.some((v) => v.cellId === cid)) {
    const occ = doc.vehicles.find((v) => v.cellId === cid)!;
    return { doc, error: `该格已有车辆 ${occ.label}（每格最多一辆）` };
  }
  const sameKind = doc.vehicles.filter((v) => v.kind === kind).length;
  const colorName = COLORS[color].name;
  const label = kind === 'loco' ? `机${sameKind + 1}` : `${colorName}${sameKind + 1}`;
  const v: Vehicle = {
    id: uid(kind === 'loco' ? 'ed-loco' : 'ed-wag'),
    kind,
    color,
    label,
    cellId: cid,
    facing: defaultFacingFor(cell),
  };
  return { doc: touch({ ...doc, vehicles: [...doc.vehicles, v] }) };
}

export function moveVehicleTo(doc: Level, vehicleId: string, x: number, y: number): OpResult {
  const v = doc.vehicles.find((v) => v.id === vehicleId);
  if (!v) return { doc, error: '车辆不存在' };
  const cell = findCellAt(doc, x, y);
  if (!cell) return { doc, error: `(${x},${y}) 没有轨道格，不能停放` };
  if (doc.vehicles.some((o) => o.id !== vehicleId && o.cellId === cell.id)) {
    return { doc, error: '目标格已被其他车辆占用' };
  }
  return {
    doc: touch({ ...doc, vehicles: doc.vehicles.map((o) => (o.id === vehicleId ? { ...o, cellId: cell.id } : o)) }),
  };
}

export function updateVehicle(doc: Level, vehicleId: string, patch: Partial<Vehicle>): Level {
  return touch({
    ...doc,
    vehicles: doc.vehicles.map((v) => (v.id === vehicleId ? { ...v, ...patch } : v)),
  });
}

export function deleteVehicle(doc: Level, vehicleId: string): Level {
  return touch({
    ...doc,
    vehicles: doc.vehicles.filter((v) => v.id !== vehicleId),
    links: doc.links.filter((l) => l.a !== vehicleId && l.b !== vehicleId),
  });
}

export function addLink(doc: Level, a: string, b: string): OpResult {
  const check = checkCouple(doc.cells, doc.vehicles, doc.links, a, b);
  if (!check.ok) return { doc, error: check.message };
  const link: Link = { ...check.link, bornSeq: doc.links.length + 1 };
  return { doc: touch({ ...doc, links: [...doc.links, link] }) };
}

export function removeLink(doc: Level, linkId: string): Level {
  return touch({ ...doc, links: doc.links.filter((l) => l.id !== linkId) });
}

export function addGoal(doc: Level, name?: string): Level {
  const id = uid('goal');
  return touch({
    ...doc,
    goals: [...doc.goals, { id, name: name ?? `目标股道 ${doc.goals.length + 1}`, cells: [], expects: [] }],
  });
}

export function removeGoal(doc: Level, goalId: string): Level {
  return touch({ ...doc, goals: doc.goals.filter((g) => g.id !== goalId) });
}

export function renameGoal(doc: Level, goalId: string, name: string): Level {
  return touch({ ...doc, goals: doc.goals.map((g) => (g.id === goalId ? { ...g, name } : g)) });
}

/** 按读序向目标股道追加一格；若该格上已有货车，自动按其颜色生成期望 */
export function appendGoalCell(doc: Level, goalId: string | null, cellId: string): OpResult {
  let next = doc;
  let gid = goalId;
  if (!gid || !doc.goals.some((g) => g.id === gid)) {
    next = addGoal(doc);
    gid = next.goals[next.goals.length - 1].id;
  }
  const goal = next.goals.find((g) => g.id === gid)!;
  if (goal.cells.includes(cellId)) {
    return { doc, error: '该格已在目标读序中（每格在读序里只出现一次）' };
  }
  const occupant = next.vehicles.find((v) => v.cellId === cellId);
  const expect: ExpectSpec =
    occupant && occupant.kind === 'wagon'
      ? { match: 'color', value: occupant.color }
      : { match: 'color', value: 'red' };
  const goals = next.goals.map((g) =>
    g.id === gid ? { ...g, cells: [...g.cells, cellId], expects: [...g.expects, expect] } : g,
  );
  return { doc: touch({ ...next, goals }) };
}

export function removeGoalSlot(doc: Level, goalId: string, index: number): Level {
  return touch({
    ...doc,
    goals: doc.goals.map((g) =>
      g.id === goalId
        ? { ...g, cells: g.cells.filter((_, i) => i !== index), expects: g.expects.filter((_, i) => i !== index) }
        : g,
    ),
  });
}

export function setGoalExpect(doc: Level, goalId: string, index: number, expect: ExpectSpec): Level {
  return touch({
    ...doc,
    goals: doc.goals.map((g) =>
      g.id === goalId
        ? { ...g, expects: g.expects.map((e, i) => (i === index ? expect : e)) }
        : g,
    ),
  });
}

export function resizeDoc(doc: Level, width: number, height: number): Level {
  const w = Math.max(4, Math.min(30, Math.round(width)));
  const h = Math.max(4, Math.min(30, Math.round(height)));
  const keepCells = doc.cells.filter((c) => c.x < w && c.y < h);
  const keepIds = new Set(keepCells.map((c) => c.id));
  const vehicles = doc.vehicles.filter((v) => keepIds.has(v.cellId));
  const keepVeh = new Set(vehicles.map((v) => v.id));
  const links = doc.links.filter((l) => keepVeh.has(l.a) && keepVeh.has(l.b));
  const goals = doc.goals.map((g) => {
    const pairs = g.cells.map((cid, i) => ({ cid, e: g.expects[i] })).filter((p) => keepIds.has(p.cid));
    return { ...g, cells: pairs.map((p) => p.cid), expects: pairs.map((p) => p.e) };
  });
  return touch({ ...doc, width: w, height: h, cells: keepCells, vehicles, links, goals });
}

/** 作者侧静态校验提示（不阻止编辑，只帮助发现堵路/规则问题） */
export function validateDoc(doc: Level): string[] {
  const warnings: string[] = [];
  if (doc.cells.length === 0) warnings.push('还没有绘制任何轨道格。');
  const graph = buildChainGraph(doc.vehicles, doc.links);
  for (const chain of graph.chains) {
    if (chain.ids.length === 1 && doc.vehicles.some((v) => v.id === chain.ids[0] && v.kind === 'wagon')) {
      // 孤立货车是允许的静止链
    }
    const locoCount = chain.vehicles.filter((v) => v.kind === 'loco').length;
    if (chain.ids.length > 1 && locoCount === 0) {
      warnings.push(`静止货车链「${chain.vehicles.map((v) => v.label).join('-')}」没有机车：试玩中只能被其他机车挂接后移动。`);
    }
    if (locoCount > 1) {
      warnings.push(`车列「${chain.vehicles.map((v) => v.label).join('-')}」含 ${locoCount} 台机车，试玩挂接/移动规则会拒绝或行为异常，请脱开。`);
    }
  }
  for (const g of doc.goals) {
    if (g.cells.length !== g.expects.length) warnings.push(`目标「${g.name}」读格与期望数量不一致。`);
    for (const cid of g.cells) {
      if (!doc.cells.some((c) => c.id === cid)) warnings.push(`目标「${g.name}」引用了不存在的轨道格 ${cid}。`);
    }
  }
  if (doc.goals.length === 0) warnings.push('尚未设置终点目标股道：试玩仍可操纵，但不会判定通关。');
  return warnings;
}
