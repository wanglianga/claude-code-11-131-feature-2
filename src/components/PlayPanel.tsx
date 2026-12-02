import { useMemo } from 'react';
import { Studio } from '../state/studio';
import { buildChainGraph } from '../engine/chains';
import { planMove } from '../engine/engine';
import { cellById, activeBranch } from '../engine/grid';
import { COLORS, DIR_LABEL } from '../engine/types';
import { HintPanel } from './HintPanel';

function MoveEndCard({ s, end }: { s: Studio; end: 'head' | 'tail' }) {
  const selId = s.selection.kind === 'vehicle' ? s.selection.id : null;
  const preview = useMemo(() => {
    if (!selId || !s.play) return null;
    return planMove(s.play, selId, end);
  }, [selId, s.play, end]);

  const disabled = !selId || s.demoRunning;
  const ok = preview?.ok === true;
  const title = end === 'head' ? '首端推进（H）' : '尾端推进（T）';

  let detail = '选择车列后可裁决该方向';
  if (preview) {
    if (preview.ok) {
      detail = `最前 ${preview.lead.label}：入口 ${DIR_LABEL[preview.entryDir]} → 出口 ${DIR_LABEL[preview.exitDir]}，目标格 (${preview.targetCell.x},${preview.targetCell.y})`;
    } else {
      detail = `${preview.code}：${preview.message}`;
    }
  }

  return (
    <button
      className={`move-btn ${end} ${ok ? 'can' : preview ? 'blocked' : ''}`}
      disabled={disabled}
      onClick={() => selId && s.runAction({ type: 'move', vehicleId: selId, end })}
      title={detail}
    >
      <span className="move-btn-title">{title}</span>
      <span className="move-btn-detail">{detail}</span>
      <span className="move-btn-arrow">{end === 'head' ? '⇥' : '⇤'}</span>
    </button>
  );
}

export function PlayPanel({ s }: { s: Studio }) {
  const graph = useMemo(
    () => (s.play ? buildChainGraph(s.play.vehicles, s.play.links) : null),
    [s.play],
  );
  const chain = s.selection.kind === 'vehicle' && s.selection.id ? graph?.chainOf.get(s.selection.id) ?? null : null;
  const ev = s.evaluation;
  const err = s.play?.lastError ?? null;

  const switches = s.play ? s.play.cells.filter((c) => c.kind === 'switch') : [];

  return (
    <div className="panel-scroll">
      {ev.allOk && (
        <div className="win-banner">
          <div className="win-title">🏆 关卡完成</div>
          <div className="win-sub">全部目标股道读格的身份/颜色与顺序正确，货车全部入位。</div>
        </div>
      )}

      {/* 可执行提示：独立于进路联锁的最少操作搜索与隔离复验 */}
      <HintPanel s={s} />

      {/* 车串实际序列 */}
      <section className="card">
        <h3>实际车串（有序无环链）</h3>
        {chain ? (
          <>
            <div className="chain-strip">
              {chain.vehicles.map((v, i) => (
                <div key={v.id} className="chain-node-wrap">
                  {i > 0 && <span className="chain-link">—</span>}
                  <div
                    className={`chain-node ${v.kind === 'loco' ? 'is-loco' : ''} ${s.selection.id === v.id ? 'selected' : ''}`}
                    style={{ borderColor: COLORS[v.color].dark }}
                    title={`${v.label} @ ${(() => {
                      const c = cellById(s.play!.cells, v.cellId);
                      return c ? `(${c.x},${c.y})` : '?';
                    })()}`}
                  >
                    <span className="chain-dot" style={{ background: COLORS[v.color].body }} />
                    <span className="chain-label">{v.label}</span>
                    <span className="chain-coord">
                      {(() => {
                        const c = cellById(s.play!.cells, v.cellId);
                        return c ? `${c.x},${c.y}` : '?';
                      })()}
                    </span>
                  </div>
                </div>
              ))}
            </div>
            <div className="muted small">
              共 {chain.ids.length} 节 · {chain.loco ? `含机车 ${chain.loco.label}（可动）` : '无机车静止链（需被机车挂接）'} ·
              两端固定，推进即沿该序列向任一端整体移动一格。
            </div>
          </>
        ) : (
          <div className="muted">点击棋盘上的机车或货车选择一条车列；序号徽标按链序显示。</div>
        )}
      </section>

      {/* 可动方向 */}
      <section className="card">
        <h3>可动方向（引擎先裁决再整列移动）</h3>
        <div className="move-grid">
          <MoveEndCard s={s} end="head" />
          <MoveEndCard s={s} end="tail" />
        </div>
        <div className="btn-row">
          <button
            className={`btn ${s.interaction.mode === 'couple-pick' ? 'btn-warn' : ''}`}
            onClick={s.interaction.mode === 'couple-pick' ? s.cancelInteraction : s.startCoupleMode}
            disabled={s.demoRunning}
          >
            {s.interaction.mode === 'couple-pick' ? '取消挂接' : '🔗 挂接（点两车端部）'}
          </button>
          <button
            className={`btn ${s.interaction.mode === 'unlink-pick' ? 'btn-warn' : ''}`}
            onClick={s.interaction.mode === 'unlink-pick' ? s.cancelInteraction : s.startUnlinkMode}
            disabled={s.demoRunning}
          >
            {s.interaction.mode === 'unlink-pick' ? '取消脱钩' : '✂️ 脱钩（点连接器）'}
          </button>
        </div>
        {s.interaction.mode === 'couple-pick' && (
          <div className="hint-line warn">挂接模式：先点一端车辆{ s.interaction.firstId ? `（已选 ${s.interaction.firstId}）` : ''}，再点相邻接通的另一端车辆。</div>
        )}
        {s.interaction.mode === 'unlink-pick' && <div className="hint-line warn">脱钩模式：点击棋盘上两车之间的挂钩。</div>}
        <div className="btn-row">
          <button className="btn" onClick={s.undoPlay} disabled={s.playPastCount === 0 || s.demoRunning}>↶ 撤销</button>
          <button className="btn" onClick={s.redoPlay} disabled={s.playFutureCount === 0 || s.demoRunning}>↷ 恢复</button>
          <button className="btn" onClick={s.resetPlay} disabled={s.demoRunning}>↺ 重置</button>
        </div>
        <div className="btn-row">
          <button className="btn btn-primary" onClick={s.demoRunning ? s.stopDemo : s.playDemo} disabled={!s.doc.solution}>
            {s.demoRunning ? '■ 停止演示' : '▶ 播放解法'}
          </button>
          <button className="btn" onClick={s.savePlaySession}>💾 存进度</button>
          <button className="btn" onClick={s.loadPlaySession}>📂 读存档</button>
        </div>
        <div className="muted small">快捷键：H 向首端推进 · T 向尾端推进 · Ctrl/⌘+Z 撤销 · Ctrl/⌘+Shift+Z 重做 · Esc 取消。</div>
      </section>

      {/* 道岔状态 */}
      <section className="card">
        <h3>道岔操纵（也可直接点击棋盘上的道岔）</h3>
        {switches.length === 0 && <div className="muted small">本关没有道岔格。</div>}
        <div className="switch-list">
          {switches.map((c) => {
            if (c.kind !== 'switch') return null;
            const occ = s.play!.vehicles.filter((v) => v.cellId === c.id);
            const branch = activeBranch(c);
            return (
              <div key={c.id} className={`switch-row ${occ.length ? 'occupied' : ''}`}>
                <div className="switch-info">
                  <b>{c.id.replace('cell-', '道岔(').replace('-', ',')})</b>
                  <span className="muted small">
                    干 {DIR_LABEL[c.trunk]} ↔ 支 {DIR_LABEL[branch]}（{c.choice}）
                  </span>
                  {occ.length > 0 && <span className="tag tag-red">被 {occ.map((v) => v.label).join('、')} 占用 · 禁切</span>}
                </div>
                <button
                  className="btn btn-small"
                  disabled={occ.length > 0 || s.demoRunning}
                  onClick={() => s.runAction({ type: 'switch', cellId: c.id })}
                >
                  切岔 → {c.choice === 'A' ? 'B' : 'A'}
                </button>
              </div>
            );
          })}
        </div>
      </section>

      {/* 被阻 / 错误原因 */}
      <section className="card">
        <h3>被阻格与停止原因</h3>
        {err ? (
          <div className={`error-card code-${err.code}`}>
            <div className="error-code">{err.code}</div>
            <div className="error-msg">{err.message}</div>
            {err.cellId && (
              <div className="muted small">
                定位格：{err.cellId}
                {err.detail ? ` · 细节 ${JSON.stringify(err.detail)}` : ''}
              </div>
            )}
          </div>
        ) : (
          <div className="muted small">最近一次裁决成功；所有目标格与相邻连接校验通过。</div>
        )}
      </section>

      {/* 终点差异 */}
      <section className="card">
        <h3>终点差异（指定股道读序逐格比对）</h3>
        {ev.goals.length === 0 && <div className="muted small">本关未设置目标股道，可在编辑器中绘制目标。</div>}
        {ev.goals.map((g) => (
          <div key={g.goal.id} className="goal-block">
            <div className="goal-name">
              {g.ok ? '✅' : '⏳'} {g.goal.name}
            </div>
            {g.slots.map((slot) => (
              <div key={slot.index} className={`goal-slot status-${slot.status}`}>
                <span className="slot-idx">{slot.index + 1}</span>
                <span className="slot-coord">({slot.x},{slot.y})</span>
                <span className="slot-expect">
                  期望：{slot.expected.match === 'color' ? (
                    <span className="inline-swatch" style={{ background: COLORS[slot.expected.value as keyof typeof COLORS]?.body ?? '#999' }} />
                  ) : null}
                  {slot.expected.match === 'color' ? COLORS[slot.expected.value as keyof typeof COLORS]?.name ?? slot.expected.value : slot.expected.value}
                </span>
                <span className="slot-actual">
                  实际：{slot.actual ? (
                    <>
                      <span className="inline-swatch" style={{ background: COLORS[slot.actual.color].body }} />
                      {slot.actual.label}
                    </>
                  ) : '空'}
                </span>
                <span className={`slot-status-dot ${slot.status}`}>{slot.status === 'ok' ? '✓' : slot.status === 'empty' ? '空' : slot.status === 'loco' ? '机' : '✕'}</span>
              </div>
            ))}
          </div>
        ))}
        {ev.unparkedWagons.length > 0 && (
          <div className="hint-line warn">尚未进入任何目标股道的货车：{ev.unparkedWagons.map((v) => v.label).join('、')}。</div>
        )}
        {ev.locoOnGoal.length > 0 && (
          <div className="hint-line error">机车占用目标读格（机车不算货车）：{ev.locoOnGoal.map((v) => v.label).join('、')}，请脱开或移走。</div>
        )}
      </section>
    </div>
  );
}
