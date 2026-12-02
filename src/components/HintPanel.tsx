import { useMemo } from 'react';
import { Studio } from '../state/studio';
import { HintReport } from '../engine/hint';
import { cellById } from '../engine/grid';

function coordOf(s: Studio, cellId: string): string {
  const c = cellById(s.play.cells, cellId);
  return c ? `(${c.x},${c.y})` : cellId;
}

function StatusBanner({ report }: { report: HintReport }) {
  if (report.status === 'solved' || report.status === 'already-won') {
    return (
      <div className="hint-status ok">
        <b>✅ 最少 {report.cost} 个按钮完成编组</b>
        <span>
          {report.mode === 'cell' ? '逐格 BFS' : '宏压缩有权搜索（Dijkstra）'} ·
          已证最短 · 隔离裁决器复验 {report.replay?.ok ? '全部通过' : '失败'}
        </span>
      </div>
    );
  }
  if (report.status === 'unsolvable') {
    return (
      <div className="hint-status error">
        <b>⛔ 已穷尽证明无解</b>
        <span>{report.reason}</span>
      </div>
    );
  }
  if (report.status === 'budget-exhausted') {
    return (
      <div className="hint-status warn">
        <b>⏳ 预算内未找到候选（未证最短）</b>
        <span>{report.reason}</span>
      </div>
    );
  }
  if (report.status === 'limit') {
    return (
      <div className="hint-status warn">
        <b>⚠️ 触发展开上限，搜索未穷尽</b>
        <span>{report.reason}</span>
      </div>
    );
  }
  return (
    <div className="hint-status info">
      <b>ℹ️ {report.status}</b>
      <span>{report.reason}</span>
    </div>
  );
}

function MacroChips({ s, report }: { s: Studio; report: HintReport }) {
  if (report.macros.length === 0) {
    return <div className="muted small">本计划没有产生宏压缩（可能为逐格模式，或最优路径上没有可合并的连续直段行驶）。</div>;
  }
  return (
    <div className="macro-list">
      {report.macros.map((m, i) => (
        <div key={i} className="macro-chip" title={`宏内逐格动作 #${m.startIndex + 1}..#${m.startIndex + m.length}`}>
          <span className="macro-badge">宏×{m.length}</span>
          <span>
            {m.vehicleLabel} {m.end === 'head' ? '向首端' : '向尾端'} {coordOf(s, m.fromCellId)} →{' '}
            {coordOf(s, m.toCellId)}
          </span>
          <span className="muted small">代价 {m.length} 按钮 · 展开为第 {m.startIndex + 1}–{m.startIndex + m.length} 步</span>
        </div>
      ))}
    </div>
  );
}

function StepList({ s, report }: { s: Studio; report: HintReport }) {
  const macroAt = useMemo(() => {
    const map = new Map<number, number>(); // 动作下标 -> 宏序号
    report.macros.forEach((m, i) => {
      for (let k = 0; k < m.length; k += 1) map.set(m.startIndex + k, i + 1);
    });
    return map;
  }, [report.macros]);

  const steps = report.replay?.steps ?? [];
  return (
    <div className="hint-step-list">
      {steps.map((step) => {
        const idx0 = step.index - 1;
        const done = idx0 < s.hintCursor;
        const current = idx0 === s.hintCursor;
        const macroNo = macroAt.get(idx0);
        const g = step.goal;
        return (
          <div
            key={step.index}
            className={`hint-step ${done ? 'done' : ''} ${current ? 'current' : ''}`}
          >
            <span className="step-no">{step.index}</span>
            <span className="step-label" title={step.label}>
              {step.linkEvent ? (
                <span className={`step-link ${step.linkEvent.type}`}>
                  {step.linkEvent.type === 'couple' ? '🔗 挂接' : '✂️ 脱钩'}
                  {step.linkEvent.aLabel}—{step.linkEvent.bLabel}
                </span>
              ) : (
                step.label
              )}
            </span>
            {macroNo ? <span className="step-macro-no">宏{macroNo}</span> : null}
            <span className="step-goal" title={`正确 ${g.ok} · 空 ${g.empty} · 机车占 ${g.loco} · 不符 ${g.wrong} · 未入位 ${g.unparked.length}`}>
              <span className="dot ok">{g.ok}</span>
              {g.empty > 0 && <span className="dot empty">空{g.empty}</span>}
              {g.loco > 0 && <span className="dot loco">机{g.loco}</span>}
              {g.wrong > 0 && <span className="dot wrong">✕{g.wrong}</span>}
              {g.allOk && <span className="dot win">达标</span>}
            </span>
          </div>
        );
      })}
    </div>
  );
}

export function HintPanel({ s }: { s: Studio }) {
  const report = s.hintReport;
  const hasPlan = report && (report.status === 'solved' || report.status === 'already-won');
  const total = report?.actions.length ?? 0;

  return (
    <section className="card hint-card">
      <h3>💡 可执行提示（独立于进路联锁的最少操作搜索）</h3>
      <div className="hint-controls">
        <div className="seg">
          <button
            className={s.hintMode === 'macro' ? 'active' : ''}
            onClick={() => s.setHintMode('macro')}
            disabled={s.hintSearching}
            title="把无分岔直段连续行驶压成宏边，边权仍为原始按钮数"
          >
            宏压缩有权搜索
          </button>
          <button
            className={s.hintMode === 'cell' ? 'active' : ''}
            onClick={() => s.setHintMode('cell')}
            disabled={s.hintSearching}
            title="逐格 BFS：状态直观，长直段中间状态更多"
          >
            逐格 BFS
          </button>
        </div>
        <label className="hint-budget">
          预算
          <input
            type="number"
            min={1}
            max={120}
            value={s.hintBudget}
            disabled={s.hintSearching}
            onChange={(e) => {
              const n = Math.max(1, Math.min(120, Number(e.target.value) || 1));
              s.setHintBudget(n);
            }}
          />
          按钮
        </label>
        <button className="btn btn-primary" onClick={s.requestHint} disabled={s.hintSearching}>
          {s.hintSearching ? '搜索中…' : report ? '↻ 重新搜索' : '🔍 求最少操作计划'}
        </button>
      </div>
      <div className="muted small">
        动作集合：向任一可动方向移一格、切空闲道岔、挂一处、脱一处，每次按钮计 1；机车空跑也计操作。
        搜索状态含每辆车身份格位、实际连接、道岔岔位与车串路径，同色不同身份目标不会合并。
      </div>

      {s.hintSearching && (
        <div className="hint-status info">
          <b>正在隔离裁决器上穷举搜索…</b>
          <span>不改动当前试玩局面；长直段关卡可能需要数秒。</span>
        </div>
      )}

      {report && !s.hintSearching && <StatusBanner report={report} />}

      {report && !s.hintSearching && (
        <div className="hint-meta muted small">
          展开 {report.expanded} 状态 · 生成 {report.generated} 状态 · 耗时 {report.ms}ms · 预算 {report.budget}
          {report.exhausted ? ' · 可达空间已穷尽' : ''}
        </div>
      )}

      {hasPlan && report && (
        <>
          {s.hintStale && (
            <div className="hint-stale-banner">
              ⚠️ 当前局面已偏离该提示的计划起点/轨迹（你手动切岔、撤销或挂脱过）。以下计划仅作
              <b>旧局面参考</b>，不能继续执行；请重新搜索。
            </div>
          )}
          <details className="hint-macros" open>
            <summary>宏压缩记录与代价（{report.macros.length} 条宏，恢复后共 {total} 个逐格按钮）</summary>
            <MacroChips s={s} report={report} />
          </details>
          <div className="hint-actions">
            <button
              className="btn btn-primary"
              onClick={s.executeHintStep}
              disabled={s.hintStale || s.hintPlaying || s.hintCursor >= total}
            >
              ⏭ 执行下一动作（{Math.min(s.hintCursor + 1, total)}/{total}）
            </button>
            <button
              className="btn"
              onClick={s.hintPlaying ? s.stopHintPlay : s.playHintAll}
              disabled={s.hintStale || s.hintCursor >= total}
            >
              {s.hintPlaying ? '■ 停止播放（不回滚已走步）' : '▶ 播放剩余全程'}
            </button>
            <button className="btn btn-ghost" onClick={s.clearHint} disabled={s.hintSearching}>
              清除提示
            </button>
          </div>
          <div className="muted small">
            已执行 {s.hintCursor}/{total} 步；播放可随时停止，已 dispatch 的步骤不会回滚，停止后仍可用「执行下一动作」单步推进。
          </div>
          <details className="hint-steps-details" open>
            <summary>隔离复验逐步明细（挂脱事件 + 每步目标差异）</summary>
            <StepList s={s} report={report} />
          </details>
        </>
      )}

      {report && !s.hintSearching && report.status !== 'solved' && report.status !== 'already-won' && (
        <div className="hint-actions">
          <button className="btn btn-ghost" onClick={s.clearHint} disabled={s.hintSearching}>
            清除提示
          </button>
        </div>
      )}

      {s.evaluation.allOk && (
        <div className="muted small" style={{ marginTop: 6 }}>
          当前局面已满足全部目标读格，搜索会直接返回 0 步计划。
        </div>
      )}
    </section>
  );
}
