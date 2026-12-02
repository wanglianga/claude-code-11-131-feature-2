import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Cell,
  ColorId,
  DIR_VEC,
  Dir,
  Link,
  Vehicle,
  COLORS,
} from '../engine/types';
import { buildCellIndex, cellById, activeBranch } from '../engine/grid';
import { buildChainGraph, Chain } from '../engine/chains';
import { planMove } from '../engine/engine';
import { isHintAligned, nextHintAction } from '../engine/hint';
import type { Studio } from '../state/studio';

const CELL = 76;
const PAD = 46;
const HALF = CELL / 2;

function dirAngle(d: Dir): number {
  return d === 0 ? -90 : d === 1 ? 0 : d === 2 ? 90 : 180;
}

function inkOn(c: ColorId): string {
  return c === 'yellow' || c === 'orange' || c === 'cyan' || c === 'pink' || c === 'gray' || c === 'green'
    ? '#22301f'
    : '#ffffff';
}

function shortLabel(label: string): string {
  const parts = label.split(/[\s·]+/);
  return parts[0] && parts[0].length <= 6 ? parts[0] : label.slice(0, 4);
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}
function ease(t: number): number {
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function useAnimProgress(seq: number | undefined, duration = 280): number {
  const [p, setP] = useState(1);
  const rafRef = useRef<number | null>(null);
  useEffect(() => {
    if (!seq) {
      setP(1);
      return;
    }
    const t0 = performance.now();
    setP(0);
    const tick = (t: number) => {
      const k = Math.min(1, (t - t0) / duration);
      setP(k);
      if (k < 1) rafRef.current = requestAnimationFrame(tick);
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current) cancelAnimationFrame(rafRef.current);
    };
  }, [seq, duration]);
  return p;
}

export function Board({ s }: { s: Studio }) {
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragRef = useRef<string | null>(null);
  const paintRef = useRef(false);
  const [dragGhost, setDragGhost] = useState<{ id: string; x: number; y: number } | null>(null);

  const level = s.mode === 'play' ? s.doc : s.draft;
  const game = s.mode === 'play' ? s.play : null;
  const cells: Cell[] = game?.cells ?? level.cells;
  const vehicles: Vehicle[] = game?.vehicles ?? level.vehicles;
  const links: Link[] = game?.links ?? level.links;

  const W = level.width;
  const H = level.height;
  const vbW = W * CELL + PAD * 2;
  const vbH = H * CELL + PAD * 2;
  const cx = (x: number) => PAD + x * CELL + HALF;
  const cy = (y: number) => PAD + y * CELL + HALF;

  const graph = useMemo(() => buildChainGraph(vehicles, links), [vehicles, links]);
  const selectedChain: Chain | null =
    s.selection.kind === 'vehicle' && s.selection.id ? graph.chainOf.get(s.selection.id) ?? null : null;

  const anim = game?.lastMove ?? null;
  const prog = useAnimProgress(anim?.seq);

  // 车辆渲染坐标（含已裁决一步的插值动画）
  const posMap = useMemo(() => {
    const m = new Map<string, { gx: number; gy: number }>();
    for (const v of vehicles) {
      const c = cellById(cells, v.cellId);
      if (c) m.set(v.id, { gx: c.x, gy: c.y });
    }
    if (anim && prog < 1) {
      const e = ease(prog);
      for (const mv of anim.moves) {
        m.set(mv.vehicleId, { gx: lerp(mv.fx, mv.tx, e), gy: lerp(mv.fy, mv.ty, e) });
      }
    }
    return m;
  }, [vehicles, cells, anim, prog]);

  const animMoveOf = (vid: string) => anim?.moves.find((m) => m.vehicleId === vid) ?? null;

  const vehicleAngle = (v: Vehicle): number => {
    const mv = animMoveOf(v.id);
    if (mv && prog < 1 && v.kind === 'wagon') {
      return (Math.atan2(mv.ty - mv.fy, mv.tx - mv.fx) * 180) / Math.PI;
    }
    if (v.kind === 'loco') return dirAngle(v.facing);
    const chain = graph.chainOf.get(v.id);
    if (chain && chain.ids.length > 1) {
      const i = chain.ids.indexOf(v.id);
      const nbId = chain.ids[i + 1] ?? chain.ids[i - 1];
      const nb = vehicles.find((x) => x.id === nbId);
      const vc = cellById(cells, v.cellId);
      const nc = nb ? cellById(cells, nb.cellId) : undefined;
      if (vc && nc) {
        const d = (() => {
          const dx = nc.x - vc.x;
          const dy = nc.y - vc.y;
          return dx === 0 && dy === -1 ? 0 : dx === 1 && dy === 0 ? 1 : dx === 0 && dy === 1 ? 2 : dx === -1 && dy === 0 ? 3 : null;
        })();
        if (d !== null) return dirAngle(d);
      }
    }
    return dirAngle(v.facing);
  };

  // 所选车列两端的可动方向预览
  const endPreviews = useMemo(() => {
    if (s.mode !== 'play' || s.selection.kind !== 'vehicle' || !game) return [];
    const out: Array<
      | { end: 'head' | 'tail'; ok: true; x: number; y: number; exit: Dir }
      | { end: 'head' | 'tail'; ok: false; cellId?: string; code: string; message: string }
    > = [];
    for (const end of ['head', 'tail'] as const) {
      const p = planMove(game, s.selection.id!, end);
      if (p.ok) out.push({ end, ok: true, x: p.targetCell.x, y: p.targetCell.y, exit: p.exitDir });
      else out.push({ end, ok: false, cellId: p.cellId, code: p.code, message: p.message });
    }
    return out;
  }, [s.mode, s.selection, game]);

  // 提示计划的“下一动作”棋盘高亮（仅在计划与当前局面对齐时显示）
  const hintMarker = useMemo(() => {
    if (s.mode !== 'play' || !game || !s.hintReport || s.hintSearching) return null;
    if (!isHintAligned(s.hintReport, game, s.hintCursor)) return null;
    const action = nextHintAction(s.hintReport, s.hintCursor);
    if (!action) return null;
    const cellAt = (id: string) => cellById(cells, id);
    if (action.type === 'move') {
      const p = planMove(game, action.vehicleId, action.end);
      if (!p.ok) return null;
      return { kind: 'move' as const, x: p.targetCell.x, y: p.targetCell.y, text: action.end === 'head' ? '首' : '尾' };
    }
    if (action.type === 'switch') {
      const c = cellAt(action.cellId);
      return c ? { kind: 'switch' as const, x: c.x, y: c.y, text: '岔' } : null;
    }
    if (action.type === 'couple') {
      const ca = s.play.vehicles.find((v) => v.id === action.a);
      const cb = s.play.vehicles.find((v) => v.id === action.b);
      const a = ca ? cellAt(ca.cellId) : undefined;
      const b = cb ? cellAt(cb.cellId) : undefined;
      return a && b ? { kind: 'couple' as const, ax: a.x, ay: a.y, bx: b.x, by: b.y } : null;
    }
    // uncouple：高亮该连接两端车辆所在格
    const link = game.links.find((l) => (l.a === action.a && l.b === action.b) || (l.a === action.b && l.b === action.a));
    if (!link) return null;
    const la = s.play.vehicles.find((v) => v.id === link.a);
    const lb = s.play.vehicles.find((v) => v.id === link.b);
    const a = la ? cellAt(la.cellId) : undefined;
    const b = lb ? cellAt(lb.cellId) : undefined;
    return a && b ? { kind: 'uncouple' as const, ax: a.x, ay: a.y, bx: b.x, by: b.y } : null;
  }, [s.mode, s.hintReport, s.hintCursor, s.hintSearching, game, cells, s.play.vehicles]);

  const toGrid = (clientX: number, clientY: number): { x: number; y: number } => {
    const svg = svgRef.current;
    if (!svg) return { x: -1, y: -1 };
    const pt = svg.createSVGPoint();
    pt.x = clientX;
    pt.y = clientY;
    const ctm = svg.getScreenCTM();
    if (!ctm) return { x: -1, y: -1 };
    const p = pt.matrixTransform(ctm.inverse());
    return { x: Math.round((p.x - PAD - HALF) / CELL), y: Math.round((p.y - PAD - HALF) / CELL) };
  };

  const toolCursor =
    s.mode === 'play'
      ? s.interaction.mode === 'normal'
        ? 'default'
        : 'crosshair'
      : s.tool === 'select'
        ? 'default'
        : 'crosshair';

  // ---------------- 轨道格渲染 ----------------

  const armPoint = (d: Dir, len = HALF) => ({ x: DIR_VEC[d].dx * len, y: DIR_VEC[d].dy * len });

  const renderTrackPaths = (c: Cell) => {
    if (c.kind === 'plain') {
      const [a, b] = c.ports;
      const pa = armPoint(a);
      const pb = armPoint(b);
      const d =
        (a + 2) % 4 === b
          ? `M ${pa.x} ${pa.y} L ${pb.x} ${pb.y}`
          : `M ${pa.x} ${pa.y} Q 0 0 ${pb.x} ${pb.y}`;
      return (
        <g>
          <path d={d} className="rail-bed" />
          <path d={d} className="rail-ties" />
          <path d={d} className="rail-line" />
        </g>
      );
    }
    if (c.kind === 'buffer') {
      const p = armPoint(c.port);
      const d = `M 0 0 L ${p.x} ${p.y}`;
      const bp = armPoint(c.port, HALF * 0.96);
      return (
        <g>
          <path d={d} className="rail-bed" />
          <path d={d} className="rail-ties" />
          <path d={d} className="rail-line" />
          <g transform={`translate(${bp.x} ${bp.y}) rotate(${dirAngle(c.port) + 90})`}>
            <rect x={-11} y={-3.5} width={22} height={7} rx={2} fill="#b91c1c" stroke="#7f1d1d" strokeWidth={1} />
            <rect x={-11} y={-3.5} width={5.5} height={7} fill="#f8fafc" />
            <rect x={0} y={-3.5} width={5.5} height={7} fill="#f8fafc" />
          </g>
        </g>
      );
    }
    // switch：三条臂；当前接通的干端↔所选支端加高亮
    const branch = activeBranch(c);
    const activeDirs: Dir[] = [c.trunk, branch];
    const pairA = armPoint(c.trunk);
    const pairB = armPoint(branch);
    const pairD =
      (c.trunk + 2) % 4 === branch
        ? `M ${pairA.x} ${pairA.y} L ${pairB.x} ${pairB.y}`
        : `M ${pairA.x} ${pairA.y} Q 0 0 ${pairB.x} ${pairB.y}`;
    return (
      <g>
        {([c.trunk, c.branchA, c.branchB] as Dir[]).map((d) => {
          const p = armPoint(d);
          const dd = `M 0 0 L ${p.x} ${p.y}`;
          const active = activeDirs.includes(d);
          return (
            <g key={d}>
              <path d={dd} className="rail-bed" opacity={active ? 1 : 0.55} />
              <path d={dd} className="rail-ties" opacity={active ? 1 : 0.4} />
              <path d={dd} className="rail-line" opacity={active ? 1 : 0.5} />
            </g>
          );
        })}
        <path d={pairD} className="switch-active-glow" />
        <path d={pairD} className="switch-active-rail" />
        <circle r={8.5} fill="#1f2937" stroke={c.choice === 'A' ? '#34d399' : '#fbbf24'} strokeWidth={2.5} />
        <text y={3.6} textAnchor="middle" fontSize={10} fontWeight={800} fill="#f8fafc">
          {c.choice}
        </text>
        <line
          x1={0}
          y1={0}
          x2={armPoint(branch, 15).x}
          y2={armPoint(branch, 15).y}
          stroke={c.choice === 'A' ? '#34d399' : '#fbbf24'}
          strokeWidth={3}
          strokeLinecap="round"
        />
      </g>
    );
  };

  const renderVehicle = (v: Vehicle, keyPrefix: string) => {
    const p = posMap.get(v.id) ?? { gx: 0, gy: 0 };
    const x = cx(p.gx);
    const y = cy(p.gy);
    const angle = vehicleAngle(v);
    const color = COLORS[v.color];
    const inSelectedChain = selectedChain?.ids.includes(v.id) ?? false;
    const isSelected = s.selection.kind === 'vehicle' && s.selection.id === v.id;
    const badgeIndex = selectedChain ? selectedChain.ids.indexOf(v.id) : -1;
    const isDragGhost = dragGhost?.id === v.id;
    return (
      <g
        key={keyPrefix + v.id}
        transform={`translate(${x} ${y})`}
        opacity={isDragGhost ? 0.45 : 1}
        style={{ cursor: s.mode === 'play' ? (s.interaction.mode === 'couple-pick' ? 'crosshair' : 'pointer') : s.tool === 'select' ? 'grab' : 'default' }}
        onPointerDown={(e) => {
          if (s.mode !== 'edit' || s.tool !== 'select') return;
          e.stopPropagation();
          dragRef.current = v.id;
          e.currentTarget.setPointerCapture?.(e.pointerId);
          setDragGhost({ id: v.id, x: Math.round(p.gx), y: Math.round(p.gy) });
        }}
        onPointerMove={(e) => {
          if (dragRef.current !== v.id) return;
          const g = toGrid(e.clientX, e.clientY);
          setDragGhost({ id: v.id, x: g.x, y: g.y });
        }}
        onPointerUp={(e) => {
          if (dragRef.current === v.id) {
            const g = toGrid(e.clientX, e.clientY);
            if (g.x >= 0) s.editorMoveVehicle(v.id, g.x, g.y);
            dragRef.current = null;
            setDragGhost(null);
          }
        }}
        onClick={(e) => {
          e.stopPropagation();
          if (dragRef.current) return;
          if (s.mode === 'play') s.playClickVehicle(v);
          else s.editorClickVehicle(v);
        }}
      >
        <g transform={`rotate(${angle})`}>
          <ellipse cx={1} cy={4} rx={v.kind === 'loco' ? 27 : 24} ry={15} fill="rgba(2,6,23,0.35)" />
          {v.kind === 'loco' ? (
            <g>
              <rect x={-27} y={-15} width={54} height={30} rx={9} fill={color.dark} />
              <rect x={-25} y={-13} width={50} height={26} rx={7} fill={color.body} />
              <rect x={-23} y={-11} width={17} height={22} rx={4} fill={color.dark} />
              <rect x={-20} y={-8} width={11} height={6} rx={1.5} fill="#dbeafe" opacity={0.95} />
              <rect x={-3} y={-9} width={25} height={18} rx={8} fill={color.light} opacity={0.55} />
              <rect x={7} y={-5} width={6} height={11} rx={2} fill="#1f2937" />
              <circle cx={23} cy={0} r={3.2} fill="#fff7cc" stroke="#a16207" strokeWidth={1} />
              <text x={4} y={4} textAnchor="middle" fontSize={10.5} fontWeight={800} fill={inkOn(v.color)}>
                {shortLabel(v.label)}
              </text>
            </g>
          ) : (
            <g>
              <rect x={-23} y={-13.5} width={46} height={27} rx={8} fill={color.dark} />
              <rect x={-21} y={-11.5} width={42} height={23} rx={6} fill={color.body} />
              <rect x={-16} y={-7.5} width={32} height={5} rx={2.5} fill={color.light} opacity={0.85} />
              <circle cx={-14} cy={-13.5} r={3.1} fill="#111827" />
              <circle cx={14} cy={-13.5} r={3.1} fill="#111827" />
              <circle cx={-14} cy={13.5} r={3.1} fill="#111827" />
              <circle cx={14} cy={13.5} r={3.1} fill="#111827" />
              <text y={3.8} textAnchor="middle" fontSize={11.5} fontWeight={800} fill={inkOn(v.color)}>
                {shortLabel(v.label)}
              </text>
            </g>
          )}
        </g>
        {inSelectedChain && (
          <rect x={-31} y={-21} width={62} height={42} rx={13} fill="none" stroke={isSelected ? '#38bdf8' : '#7dd3fc'} strokeWidth={isSelected ? 3 : 1.8} strokeDasharray={isSelected ? undefined : '5 4'} className={isSelected ? 'selected-ring' : undefined} />
        )}
        {badgeIndex >= 0 && (
          <g transform="translate(21 -19)">
            <circle r={9.5} fill="#0284c7" stroke="#e0f2fe" strokeWidth={1.6} />
            <text y={3.6} textAnchor="middle" fontSize={10.5} fontWeight={800} fill="#ffffff">
              {badgeIndex + 1}
            </text>
          </g>
        )}
      </g>
    );
  };

  const errorCell = game?.lastError?.cellId ? cellById(cells, game.lastError.cellId) : undefined;

  return (
    <div className="board-scroll">
      <svg
        ref={svgRef}
        className="board-svg"
        viewBox={`0 0 ${vbW} ${vbH}`}
        preserveAspectRatio="xMidYMid meet"
        style={{ cursor: toolCursor, touchAction: 'none' }}
        onPointerDown={(e) => {
          if (s.mode !== 'edit') return;
          if (!['track', 'switch', 'buffer', 'erase', 'goal', 'loco', 'wagon'].includes(s.tool)) return;
          paintRef.current = true;
          const g = toGrid(e.clientX, e.clientY);
          if (g.x >= 0) s.editorPaintAt(g.x, g.y);
        }}
        onPointerMove={(e) => {
          if (!paintRef.current || s.mode !== 'edit') return;
          const g = toGrid(e.clientX, e.clientY);
          if (g.x >= 0 && g.y >= 0 && g.x < W && g.y < H) s.editorPaintAt(g.x, g.y);
        }}
        onPointerUp={() => {
          paintRef.current = false;
        }}
        onPointerLeave={() => {
          paintRef.current = false;
        }}
        onClick={() => {
          // 点击空白处取消选择（具体格/车的点击已 stopPropagation）
          if (s.mode === 'play' && s.interaction.mode === 'normal') s.setSelection({ kind: null });
          if (s.mode === 'edit' && s.tool === 'select') s.setSelection({ kind: null });
        }}
      >
        <defs>
          <filter id="softGlow" x="-60%" y="-60%" width="220%" height="220%">
            <feGaussianBlur stdDeviation="3.2" result="b" />
            <feMerge>
              <feMergeNode in="b" />
              <feMergeNode in="SourceGraphic" />
            </feMerge>
          </filter>
        </defs>

        <rect x={4} y={4} width={vbW - 8} height={vbH - 8} rx={18} fill="#111827" stroke="#263041" strokeWidth={2} />

        {/* 网格点 */}
        {Array.from({ length: H }, (_, y) =>
          Array.from({ length: W }, (_, x) => (
            <circle key={`dot-${x}-${y}`} cx={cx(x)} cy={cy(y)} r={1.3} fill="rgba(148,163,184,0.22)" />
          )),
        )}

        {/* 终点目标股道标记 */}
        {s.evaluation.goals.flatMap((gres) =>
          gres.slots.map((slot) => (
            <g key={`goal-${slot.goalId}-${slot.index}`} pointerEvents="none">
              <rect
                x={cx(slot.x) - HALF + 4}
                y={cy(slot.y) - HALF + 4}
                width={CELL - 8}
                height={CELL - 8}
                rx={13}
                fill={slot.status === 'ok' ? 'rgba(52,211,153,0.12)' : 'rgba(124,156,255,0.10)'}
                stroke={slot.status === 'ok' ? '#34d399' : '#7c9cff'}
                strokeWidth={2}
                strokeDasharray="8 6"
              />
              <g transform={`translate(${cx(slot.x) - HALF + 15} ${cy(slot.y) - HALF + 15})`}>
                <circle r={11} fill={slot.status === 'ok' ? '#059669' : '#4f6df5'} stroke="#eef2ff" strokeWidth={1.5} />
                <text y={3.8} textAnchor="middle" fontSize={11} fontWeight={800} fill="#fff">
                  {slot.index + 1}
                </text>
              </g>
              {slot.expected.match === 'color' ? (
                <circle
                  cx={cx(slot.x) + HALF - 15}
                  cy={cy(slot.y) + HALF - 15}
                  r={8}
                  fill={COLORS[slot.expected.value as ColorId]?.body ?? '#999'}
                  stroke="#ffffff"
                  strokeWidth={2}
                />
              ) : (
                <g transform={`translate(${cx(slot.x) + HALF - 15} ${cy(slot.y) + HALF - 15})`}>
                  <rect x={-9} y={-9} width={18} height={18} rx={4} fill="#4f6df5" stroke="#fff" strokeWidth={1.5} />
                  <text y={3.5} textAnchor="middle" fontSize={9} fontWeight={800} fill="#fff">ID</text>
                </g>
              )}
              <g transform={`translate(${cx(slot.x) + HALF - 13} ${cy(slot.y) - HALF + 13})`}>
                <circle r={9} fill={slot.status === 'ok' ? '#16a34a' : slot.status === 'empty' ? '#64748b' : '#dc2626'} />
                <text y={3.4} textAnchor="middle" fontSize={11} fontWeight={900} fill="#fff">
                  {slot.status === 'ok' ? '✓' : slot.status === 'empty' ? '·' : '✕'}
                </text>
              </g>
            </g>
          )),
        )}

        {/* 轨道格 */}
        {cells.map((c) => (
          <g
            key={c.id}
            transform={`translate(${cx(c.x)} ${cy(c.y)})`}
            onClick={(e) => {
              e.stopPropagation();
              if (s.mode === 'play') s.playClickCell(c.id, c.kind);
              // 编辑模式下仅选择工具响应格点击；绘制类工具的落格由 SVG 根 pointerdown/move 统一处理，避免重复提交
              else if (s.tool === 'select') s.editorClickCell(c.id, c.x, c.y);
            }}
          >
            <rect x={-HALF} y={-HALF} width={CELL} height={CELL} fill="transparent" />
            {renderTrackPaths(c)}
            {s.mode === 'edit' && s.selection.kind === 'cell' && s.selection.id === c.id && (
              <rect x={-HALF + 2} y={-HALF + 2} width={CELL - 4} height={CELL - 4} rx={10} fill="none" stroke="#38bdf8" strokeWidth={2.5} strokeDasharray="6 4" />
            )}
            {s.mode === 'play' && c.kind === 'switch' && (
              <rect x={-HALF + 2} y={-HALF + 2} width={CELL - 4} height={CELL - 4} rx={10} fill="none" stroke="transparent" style={{ cursor: 'pointer' }} />
            )}
          </g>
        ))}

        {/* 被阻格高亮 */}
        {errorCell && (
          <g pointerEvents="none">
            <rect
              x={cx(errorCell.x) - HALF + 3}
              y={cy(errorCell.y) - HALF + 3}
              width={CELL - 6}
              height={CELL - 6}
              rx={12}
              fill="rgba(220,38,38,0.14)"
              stroke="#ef4444"
              strokeWidth={3}
              className="error-pulse"
            />
            <g transform={`translate(${cx(errorCell.x) + HALF - 14} ${cy(errorCell.y) - HALF + 14})`}>
              <circle r={10} fill="#dc2626" />
              <text y={4} textAnchor="middle" fontSize={13} fontWeight={900} fill="#fff">!</text>
            </g>
          </g>
        )}

        {/* 所选车列两端方向预览 */}
        {endPreviews.map((p) => {
          if (p.ok) {
            return (
              <g key={`prev-${p.end}`} pointerEvents="none">
                <circle cx={cx(p.x)} cy={cy(p.y)} r={17} fill="rgba(34,197,94,0.16)" stroke="#22c55e" strokeWidth={2.5} strokeDasharray="5 4" />
                <text x={cx(p.x)} y={cy(p.y) + 4} textAnchor="middle" fontSize={12} fontWeight={900} fill="#4ade80">
                  {p.end === 'head' ? '首' : '尾'}
                </text>
              </g>
            );
          }
          if (p.cellId) {
            const c = cellById(cells, p.cellId);
            if (!c) return null;
            return (
              <g key={`prev-${p.end}`} pointerEvents="none">
                <circle cx={cx(c.x)} cy={cy(c.y)} r={15} fill="rgba(249,115,22,0.15)" stroke="#f97316" strokeWidth={2} />
                <text x={cx(c.x)} y={cy(c.y) + 4.5} textAnchor="middle" fontSize={14} fontWeight={900} fill="#fb923c">✕</text>
              </g>
            );
          }
          return null;
        })}

        {/* 提示计划“下一动作”高亮 */}
        {hintMarker && (
          <g pointerEvents="none">
            {(hintMarker.kind === 'move' || hintMarker.kind === 'switch') && (
              <g>
                <rect
                  x={cx(hintMarker.x) - HALF + 5}
                  y={cy(hintMarker.y) - HALF + 5}
                  width={CELL - 10}
                  height={CELL - 10}
                  rx={13}
                  fill="rgba(56,189,248,0.16)"
                  stroke="#38bdf8"
                  strokeWidth={3}
                  strokeDasharray="7 5"
                  className="hint-next-pulse"
                />
                <g transform={`translate(${cx(hintMarker.x) + HALF - 14} ${cy(hintMarker.y) - HALF + 14})`}>
                  <circle r={11} fill="#0284c7" stroke="#e0f2fe" strokeWidth={1.6} />
                  <text y={4} textAnchor="middle" fontSize={11} fontWeight={900} fill="#fff">
                    {hintMarker.text}
                  </text>
                </g>
              </g>
            )}
            {(hintMarker.kind === 'couple' || hintMarker.kind === 'uncouple') && (
              <>
                {[
                  [hintMarker.ax, hintMarker.ay],
                  [hintMarker.bx, hintMarker.by],
                ].map(([x, y], i) => (
                  <rect
                    key={i}
                    x={cx(x) - HALF + 5}
                    y={cy(y) - HALF + 5}
                    width={CELL - 10}
                    height={CELL - 10}
                    rx={13}
                    fill={hintMarker.kind === 'couple' ? 'rgba(34,197,94,0.14)' : 'rgba(245,158,11,0.16)'}
                    stroke={hintMarker.kind === 'couple' ? '#22c55e' : '#f59e0b'}
                    strokeWidth={3}
                    strokeDasharray="7 5"
                    className="hint-next-pulse"
                  />
                ))}
                <g transform={`translate(${(cx(hintMarker.ax) + cx(hintMarker.bx)) / 2} ${(cy(hintMarker.ay) + cy(hintMarker.by)) / 2})`}>
                  <circle r={12} fill={hintMarker.kind === 'couple' ? '#16a34a' : '#d97706'} stroke="#fff" strokeWidth={1.6} />
                  <text y={4.2} textAnchor="middle" fontSize={13} fontWeight={900} fill="#fff">
                    {hintMarker.kind === 'couple' ? '🔗' : '✂'}
                  </text>
                </g>
              </>
            )}
          </g>
        )}

        {/* 连接器 / 挂钩 */}
        {links.map((lk) => {
          const va = vehicles.find((v) => v.id === lk.a);
          const vb = vehicles.find((v) => v.id === lk.b);
          if (!va || !vb) return null;
          const pa = posMap.get(va.id);
          const pb = posMap.get(vb.id);
          if (!pa || !pb) return null;
          const ax = cx(pa.gx);
          const ay = cy(pa.gy);
          const bx = cx(pb.gx);
          const by = cy(pb.gy);
          const angle = (Math.atan2(by - ay, bx - ax) * 180) / Math.PI;
          const mx = (ax + bx) / 2;
          const my = (ay + by) / 2;
          const armed = s.mode === 'play' && s.interaction.mode === 'unlink-pick';
          const selected = s.selection.kind === 'link' && s.selection.id === lk.id;
          return (
            <g key={lk.id}>
              <line x1={ax} y1={ay} x2={bx} y2={by} stroke="#0f172a" strokeWidth={5} strokeLinecap="round" opacity={0.85} />
              <g transform={`translate(${mx} ${my}) rotate(${angle})`}>
                <rect x={-6} y={-4.5} width={12} height={9} rx={2.5} fill={armed || selected ? '#f59e0b' : '#94a3b8'} stroke="#0f172a" strokeWidth={1.4} />
              </g>
              {(armed || selected) && <circle cx={mx} cy={my} r={13} fill="none" stroke="#f59e0b" strokeWidth={2} className="error-pulse" />}
              <circle
                cx={mx}
                cy={my}
                r={17}
                fill="transparent"
                style={{ cursor: s.mode === 'play' ? (armed ? 'pointer' : 'pointer') : s.tool === 'unlink' ? 'pointer' : 'default' }}
                onClick={(e) => {
                  e.stopPropagation();
                  if (s.mode === 'play') s.playClickLink(lk.id);
                  else s.editorClickLink(lk.id);
                }}
              />
            </g>
          );
        })}

        {/* 车辆 */}
        {vehicles.map((v) => renderVehicle(v, 'v-'))}

        {/* 编辑器拖拽幽灵 */}
        {dragGhost && (
          <g pointerEvents="none" transform={`translate(${cx(dragGhost.x)} ${cy(dragGhost.y)})`}>
            <rect x={-26} y={-16} width={52} height={32} rx={9} fill="rgba(56,189,248,0.25)" stroke="#38bdf8" strokeWidth={2.5} strokeDasharray="6 4" />
          </g>
        )}

        {cells.length === 0 && (
          <text x={vbW / 2} y={vbH / 2} textAnchor="middle" fontSize={18} fill="#7c8aa5">
            空白网格：在右侧选择「轨道」工具，点击或按住拖动绘制离散轨道格
          </text>
        )}
      </svg>
    </div>
  );
}
