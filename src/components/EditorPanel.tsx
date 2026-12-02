import { Studio } from '../state/studio';
import {
  COLOR_IDS,
  COLORS,
  ColorId,
  Dir,
  ExpectSpec,
} from '../engine/types';
import { PLAIN_PRESETS, SWITCH_PRESETS } from '../engine/grid';
import { EditorTool } from '../editor/ops';

const TOOLS: Array<{ id: EditorTool; label: string; icon: string; hint: string }> = [
  { id: 'select', label: '选择/拖动', icon: '🖱️', hint: '点选格子/车辆/挂钩；在空白轨道上可拖动车辆换位' },
  { id: 'track', label: '轨道格', icon: '🛤️', hint: '选择一种普通格（直线/弯轨），点击或按住拖动绘制' },
  { id: 'switch', label: '道岔', icon: '🔀', hint: '干端 + 两支端；试玩时可切换接通的支端' },
  { id: 'buffer', label: '车挡', icon: '⛔', hint: '尽头格，只有一个端口' },
  { id: 'loco', label: '机车', icon: '🚂', hint: '选颜色后点击轨道格放置一台机车' },
  { id: 'wagon', label: '货车', icon: '🚃', hint: '选颜色后点击轨道格放置一节货车' },
  { id: 'link', label: '挂接', icon: '🔗', hint: '依次点击两个相邻接通格上的车列端部车辆' },
  { id: 'unlink', label: '拆钩', icon: '✂️', hint: '点击棋盘上的连接器删除一处连接' },
  { id: 'goal', label: '目标读序', icon: '🎯', hint: '选中目标股道后，按读序依次点击轨道格追加' },
  { id: 'erase', label: '擦除', icon: '🧽', hint: '点击格/车辆/连接删除（级联清理引用）' },
];

const DIR_BUTTONS: Array<{ d: Dir; label: string }> = [
  { d: 0, label: '北' },
  { d: 1, label: '东' },
  { d: 2, label: '南' },
  { d: 3, label: '西' },
];

export function EditorPanel({ s }: { s: Studio }) {
  const d = s.draft;
  const selectedVehicle = s.selection.kind === 'vehicle' ? d.vehicles.find((v) => v.id === s.selection.id) : null;
  const selectedCell = s.selection.kind === 'cell' ? d.cells.find((c) => c.id === s.selection.id) : null;
  const selectedLink = s.selection.kind === 'link' ? d.links.find((l) => l.id === s.selection.id) : null;
  const activeGoal = d.goals.find((g) => g.id === s.activeGoalId) ?? d.goals[0] ?? null;

  const chooseTool = (id: EditorTool) => {
    s.setTool(id);
    if (id === 'track' && s.paintPiece.kind !== 'plain') s.setPaintPiece({ kind: 'plain', ports: [3, 1] });
    if (id === 'switch' && s.paintPiece.kind !== 'switch')
      s.setPaintPiece({ kind: 'switch', trunk: 3, branchA: 1, branchB: 0, choice: 'A' });
    if (id === 'buffer' && s.paintPiece.kind !== 'buffer') s.setPaintPiece({ kind: 'buffer', port: 1 });
  };

  const patchCell = (cellId: string, patch: Record<string, unknown>) => {
    s.commitDraft({ ...d, cells: d.cells.map((c) => (c.id === cellId ? ({ ...c, ...patch } as typeof c) : c)) });
  };

  const addGoal = () => {
    const next = s.ops.addGoal(d);
    s.commitDraft(next);
    s.setActiveGoalId(next.goals[next.goals.length - 1].id);
  };

  return (
    <div className="panel-scroll">
      <div className="btn-row sticky-actions">
        <button className="btn btn-primary" onClick={s.saveProject}>💾 保存工程（IndexedDB）{s.dirty ? ' •' : ''}</button>
        <button className="btn" onClick={() => s.setMode('play')}>▶ 试玩此关</button>
      </div>
      <div className="btn-row">
        <button className="btn" onClick={s.undoEdit} disabled={s.editPastCount === 0}>↶ 撤销工程</button>
        <button className="btn" onClick={s.redoEdit} disabled={s.editFutureCount === 0}>↷ 重做</button>
      </div>

      {/* 工具 */}
      <section className="card">
        <h3>绘制工具</h3>
        <div className="tool-grid">
          {TOOLS.map((t) => (
            <button
              key={t.id}
              className={`tool-btn ${s.tool === t.id ? 'active' : ''}`}
              onClick={() => chooseTool(t.id)}
              title={t.hint}
            >
              <span className="tool-icon">{t.icon}</span>
              <span className="tool-label">{t.label}</span>
            </button>
          ))}
        </div>
        <div className="hint-line">{TOOLS.find((t) => t.id === s.tool)?.hint}</div>

        {/* 普通格形态 */}
        {s.tool === 'track' && (
          <div className="piece-grid">
            {PLAIN_PRESETS.map((p) => (
              <button
                key={p.label}
                className={`piece-btn ${s.paintPiece.kind === 'plain' && s.paintPiece.ports.join() === p.ports.join() ? 'active' : ''}`}
                onClick={() => s.setPaintPiece({ kind: 'plain', ports: p.ports })}
              >
                <svg width="34" height="34" viewBox="-17 -17 34 34">
                  <path
                    d={
                      (p.ports[0] + 2) % 4 === p.ports[1]
                        ? `M ${dirVec(p.ports[0])} L ${dirVec(p.ports[1])}`
                        : `M ${dirVec(p.ports[0])} Q 0 0 ${dirVec(p.ports[1])}`
                    }
                    stroke="#c7d2fe"
                    strokeWidth={4}
                    strokeLinecap="round"
                    fill="none"
                  />
                </svg>
                <span>{p.label}</span>
              </button>
            ))}
          </div>
        )}

        {/* 道岔形态 */}
        {s.tool === 'switch' && (
          <div className="piece-grid">
            {SWITCH_PRESETS.map((p, i) => (
              <button
                key={i}
                className={`piece-btn wide ${s.paintPiece.kind === 'switch' && s.paintPiece.trunk === p.trunk && s.paintPiece.branchA === p.branchA && s.paintPiece.branchB === p.branchB ? 'active' : ''}`}
                onClick={() => s.setPaintPiece({ kind: 'switch', trunk: p.trunk, branchA: p.branchA, branchB: p.branchB, choice: 'A' })}
              >
                <svg width="34" height="34" viewBox="-17 -17 34 34">
                  {([p.trunk, p.branchA, p.branchB] as Dir[]).map((dd) => (
                    <line key={dd} x1={0} y1={0} x2={dirVec(dd).x} y2={dirVec(dd).y} stroke={dd === p.trunk ? '#fbbf24' : '#94a3b8'} strokeWidth={3.4} strokeLinecap="round" />
                  ))}
                  <circle r={3.4} fill="#1f2937" stroke="#fbbf24" strokeWidth={1.6} />
                </svg>
                <span>{p.label}</span>
              </button>
            ))}
            <div className="muted small">放置后默认接通「干端 ↔ A 支端」；试玩中点击道岔或右侧状态按钮切换。</div>
          </div>
        )}

        {/* 车挡方向 */}
        {s.tool === 'buffer' && (
          <div className="dir-row">
            {DIR_BUTTONS.map((b) => (
              <button
                key={b.d}
                className={`btn btn-small ${s.paintPiece.kind === 'buffer' && s.paintPiece.port === b.d ? 'btn-primary' : ''}`}
                onClick={() => s.setPaintPiece({ kind: 'buffer', port: b.d })}
              >
                端口朝{b.label}
              </button>
            ))}
          </div>
        )}

        {/* 车辆颜色 */}
        {(s.tool === 'loco' || s.tool === 'wagon') && (
          <div className="color-row">
            {COLOR_IDS.map((c: ColorId) => (
              <button
                key={c}
                className={`color-swatch ${s.vehicleColor === c ? 'active' : ''}`}
                style={{ background: COLORS[c].body }}
                title={COLORS[c].name}
                onClick={() => s.setVehicleColor(c)}
              />
            ))}
          </div>
        )}
      </section>

      {/* 选中对象属性 */}
      <section className="card">
        <h3>属性编辑</h3>
        {selectedVehicle && (
          <div className="prop-form">
            <label>
              名称
              <input
                value={selectedVehicle.label}
                onChange={(e) => s.patchDraft(s.ops.updateVehicle(d, selectedVehicle.id, { label: e.target.value }))}
              />
            </label>
            <label>
              类型
              <select
                value={selectedVehicle.kind}
                onChange={(e) => s.commitDraft(s.ops.updateVehicle(d, selectedVehicle.id, { kind: e.target.value as 'loco' | 'wagon' }))}
              >
                <option value="wagon">货车</option>
                <option value="loco">机车</option>
              </select>
            </label>
            <div className="prop-line">
              <span>颜色</span>
              <div className="color-row compact">
                {COLOR_IDS.map((c) => (
                  <button
                    key={c}
                    className={`color-swatch sm ${selectedVehicle.color === c ? 'active' : ''}`}
                    style={{ background: COLORS[c].body }}
                    onClick={() => s.commitDraft(s.ops.updateVehicle(d, selectedVehicle.id, { color: c }))}
                  />
                ))}
              </div>
            </div>
            <div className="prop-line">
              <span>车头朝向（单车移动语义）</span>
              <div className="dir-row">
                {DIR_BUTTONS.map((b) => (
                  <button
                    key={b.d}
                    className={`btn btn-small ${selectedVehicle.facing === b.d ? 'btn-primary' : ''}`}
                    onClick={() => s.commitDraft(s.ops.updateVehicle(d, selectedVehicle.id, { facing: b.d }))}
                  >
                    {b.label}
                  </button>
                ))}
              </div>
            </div>
            <button className="btn btn-danger" onClick={() => { s.commitDraft(s.ops.deleteVehicle(d, selectedVehicle.id)); s.setSelection({ kind: null }); }}>
              删除该车辆（及相关连接）
            </button>
          </div>
        )}

        {selectedCell && (
          <div className="prop-form">
            <div className="muted">
              格 {selectedCell.id} · 坐标 ({selectedCell.x},{selectedCell.y}) · 类型：
              {selectedCell.kind === 'plain' ? '普通格' : selectedCell.kind === 'switch' ? '道岔' : '车挡'}
            </div>
            {selectedCell.kind === 'switch' && (
              <>
                <div className="prop-line">
                  <span>初始岔位</span>
                  <button className="btn btn-small" onClick={() => patchCell(selectedCell.id, { choice: selectedCell.choice === 'A' ? 'B' : 'A' })}>
                    当前 {selectedCell.choice}（点击切换）
                  </button>
                </div>
                <div className="prop-line">
                  <span>道岔形态（干端/支端）</span>
                  <div className="piece-grid">
                    {SWITCH_PRESETS.map((p, i) => (
                      <button
                        key={i}
                        className="piece-btn wide"
                        onClick={() => patchCell(selectedCell.id, { trunk: p.trunk, branchA: p.branchA, branchB: p.branchB })}
                      >
                        <span>{p.label}</span>
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            {selectedCell.kind === 'plain' && (
              <div className="piece-grid">
                {PLAIN_PRESETS.map((p) => (
                  <button
                    key={p.label}
                    className={`piece-btn ${selectedCell.ports.join() === p.ports.join() ? 'active' : ''}`}
                    onClick={() => patchCell(selectedCell.id, { ports: p.ports })}
                  >
                    <span>{p.label}</span>
                  </button>
                ))}
              </div>
            )}
            {selectedCell.kind === 'buffer' && (
              <div className="dir-row">
                {DIR_BUTTONS.map((b) => (
                  <button
                    key={b.d}
                    className={`btn btn-small ${selectedCell.port === b.d ? 'btn-primary' : ''}`}
                    onClick={() => patchCell(selectedCell.id, { port: b.d })}
                  >
                    端口朝{b.label}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        {selectedLink && (
          <div className="prop-form">
            <div className="muted">连接 {selectedLink.id}</div>
            <div>
              {d.vehicles.find((v) => v.id === selectedLink.a)?.label ?? selectedLink.a}
              {' ↔ '}
              {d.vehicles.find((v) => v.id === selectedLink.b)?.label ?? selectedLink.b}
            </div>
            <button className="btn btn-danger" onClick={() => { s.commitDraft(s.ops.removeLink(d, selectedLink.id)); s.setSelection({ kind: null }); }}>
              删除该连接
            </button>
          </div>
        )}

        {!selectedVehicle && !selectedCell && !selectedLink && <div className="muted small">用「选择/拖动」工具点击棋盘上的车辆、轨道格或连接器进行编辑。</div>}
      </section>

      {/* 目标股道 */}
      <section className="card">
        <h3>终点目标股道（读序比对）</h3>
        <div className="btn-row">
          {d.goals.map((g) => (
            <button
              key={g.id}
              className={`btn btn-small ${activeGoal?.id === g.id ? 'btn-primary' : ''}`}
              onClick={() => s.setActiveGoalId(g.id)}
            >
              {g.name.length > 10 ? g.name.slice(0, 10) + '…' : g.name}（{g.cells.length}格）
            </button>
          ))}
          <button className="btn btn-small" onClick={addGoal}>＋ 新建目标</button>
        </div>
        {activeGoal && (
          <div className="prop-form">
            <label>
              股道名称
              <input value={activeGoal.name} onChange={(e) => s.patchDraft(s.ops.renameGoal(d, activeGoal.id, e.target.value))} />
            </label>
            {activeGoal.cells.length === 0 && <div className="hint-line">切换到「目标读序」工具，在棋盘上按读序依次点击目标股道的格子。</div>}
            {activeGoal.cells.map((cid, i) => {
              const cell = d.cells.find((c) => c.id === cid);
              const exp: ExpectSpec = activeGoal.expects[i] ?? { match: 'color', value: 'red' };
              const value = exp.match === 'color' ? `color:${exp.value}` : `id:${exp.value}`;
              return (
                <div key={cid} className="goal-edit-row">
                  <span className="slot-idx">{i + 1}</span>
                  <span className="muted small">({cell?.x ?? '?'},{cell?.y ?? '?'})</span>
                  <select
                    value={value}
                    onChange={(e) => {
                      const [m, v] = e.target.value.split(':');
                      s.commitDraft(s.ops.setGoalExpect(d, activeGoal.id, i, { match: m === 'id' ? 'id' : 'color', value: v }));
                    }}
                  >
                    <optgroup label="按颜色">
                      {COLOR_IDS.map((c) => (
                        <option key={c} value={`color:${c}`}>{COLORS[c].name}货车</option>
                      ))}
                    </optgroup>
                    <optgroup label="按车辆身份">
                      {d.vehicles.map((v) => (
                        <option key={v.id} value={`id:${v.id}`}>{v.label}（{v.id}）</option>
                      ))}
                    </optgroup>
                  </select>
                  <button className="btn btn-small btn-danger" onClick={() => s.commitDraft(s.ops.removeGoalSlot(d, activeGoal.id, i))}>删</button>
                </div>
              );
            })}
            <button className="btn btn-danger" onClick={() => { s.commitDraft(s.ops.removeGoal(d, activeGoal.id)); s.setActiveGoalId(null); }}>
              删除该目标股道
            </button>
          </div>
        )}
      </section>

      {/* 关卡元信息与尺寸 */}
      <section className="card">
        <h3>工程信息</h3>
        <div className="prop-form">
          <label>关卡名称<input value={d.name} onChange={(e) => s.patchDraft({ ...d, name: e.target.value })} /></label>
          <label>作者<input value={d.author ?? ''} onChange={(e) => s.patchDraft({ ...d, author: e.target.value })} /></label>
          <label>说明<textarea rows={3} value={d.description} onChange={(e) => s.patchDraft({ ...d, description: e.target.value })} /></label>
          <div className="size-row">
            <label>宽 <input type="number" min={4} max={30} defaultValue={d.width} key={`w-${d.width}`} id="doc-width" /></label>
            <label>高 <input type="number" min={4} max={30} defaultValue={d.height} key={`h-${d.height}`} id="doc-height" /></label>
            <button
              className="btn"
              onClick={() => {
                const w = Number((document.getElementById('doc-width') as HTMLInputElement).value) || d.width;
                const h = Number((document.getElementById('doc-height') as HTMLInputElement).value) || d.height;
                s.commitDraft(s.ops.resize(d, w, h));
              }}
            >
              应用尺寸
            </button>
          </div>
        </div>
      </section>

      {/* 作者校验提示 */}
      <section className="card">
        <h3>作者诊断（堵路/规则提示）</h3>
        {s.editorWarnings.length === 0 ? <div className="hint-line ok">未发现结构问题。</div> : (
          <ul className="warning-list">
            {s.editorWarnings.map((w, i) => (
              <li key={i}>⚠️ {w}</li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function dirVec(d: Dir): { x: number; y: number } {
  return d === 0 ? { x: 0, y: -15 } : d === 1 ? { x: 15, y: 0 } : d === 2 ? { x: 0, y: 15 } : { x: -15, y: 0 };
}
