import { useMemo } from 'react';
import { Studio } from '../state/studio';
import { buildChainGraph } from '../engine/chains';
import { COLORS } from '../engine/types';

export function LogPanel({ s }: { s: Studio }) {
  const log = s.play ? [...s.play.log].reverse() : [];
  const graph = useMemo(() => (s.play ? buildChainGraph(s.play.vehicles, s.play.links) : null), [s.play]);
  const couplings = s.play?.log.filter((e) => e.action === '挂接' && e.ok) ?? [];

  return (
    <div className="panel-scroll">
      <section className="card">
        <h3>堵路归因：哪次挂接形成了当前车串</h3>
        {s.play?.lastError ? (
          <div className={`error-card code-${s.play.lastError.code}`}>
            <div className="error-code">最近拦截 · {s.play.lastError.code}</div>
            <div className="error-msg">{s.play.lastError.message}</div>
          </div>
        ) : (
          <div className="hint-line ok">当前没有被拦截的操作。</div>
        )}
        <div className="attribution">
          <div className="muted small">当前各车列构成（连接出生序号对应下方挂接日志的 #seq）：</div>
          {graph?.chains.map((ch, i) => (
            <div key={i} className="chain-attrib">
              <span className="chain-attrib-seq">列{i + 1}</span>
              {ch.vehicles.map((v) => (
                <span key={v.id} className="attrib-chip" style={{ borderColor: v.kind === 'loco' ? '#b08a1e' : COLORS[v.color].dark }}>
                  <i style={{ background: COLORS[v.color].body }} />
                  {v.label}
                </span>
              ))}
              {ch.linkIds.length > 0 && <span className="muted small">连接数 {ch.linkIds.length}</span>}
            </div>
          ))}
        </div>
        <div className="coupling-history">
          {couplings.length === 0 && <div className="muted small">本试玩尚未发生挂接。</div>}
          {couplings.map((e) => (
            <div key={e.seq + '-' + e.time} className="log-entry ok compact">
              <span className="log-seq">#{e.seq}</span>
              <span className="log-action">挂接</span>
              <span className="log-msg">{e.message}</span>
            </div>
          ))}
        </div>
      </section>

      <section className="card">
        <h3>操作日志（裁决记录，新→旧）</h3>
        <div className="log-list">
          {log.map((e, i) => (
            <div key={`${e.seq}-${e.time}-${i}`} className={`log-entry ${e.ok ? 'ok' : 'fail'}`}>
              <span className="log-seq">#{e.seq}</span>
              <span className={`log-badge ${e.ok ? 'ok' : 'fail'}`}>{e.ok ? '✓' : '✕'}</span>
              <span className="log-action">{e.action}</span>
              {e.code && <span className="log-code">{e.code}</span>}
              <span className="log-msg">{e.message}</span>
            </div>
          ))}
        </div>
      </section>
    </div>
  );
}
