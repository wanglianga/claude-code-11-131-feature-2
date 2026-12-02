import { useStudio } from './state/studio';
import { Board } from './components/Board';
import { PlayPanel } from './components/PlayPanel';
import { EditorPanel } from './components/EditorPanel';
import { LogPanel } from './components/LogPanel';
import { ChecksModal, HelpModal, LibraryModal } from './components/Modals';

export default function App() {
  const s = useStudio();

  // 点击已激活的模式/页签不重置试玩；只有真正切换模式时才由 hook 重建运行态
  const goMode = (m: 'play' | 'edit') => {
    if (s.mode !== m) s.setMode(m);
  };

  return (
    <div className="app">
      <header className="topbar">
        <div className="brand">
          <span className="brand-mark">🚂</span>
          <div className="brand-text">
            <strong>调车轨道工坊</strong>
            <small>Rail Yard Shunting Studio · React + SVG + IndexedDB</small>
          </div>
        </div>

        <div className="top-actions">
          <button className="btn btn-ghost" onClick={() => s.setModal('library')}>📚 工程库</button>
          <button className="btn btn-ghost" onClick={() => s.setModal('checks')}>🧪 场景自检</button>
          <button className="btn btn-ghost" onClick={() => s.setModal('help')}>❓ 规则</button>
        </div>

        <div className="mode-switch" role="tablist">
          <button className={s.mode === 'play' ? 'active play' : ''} onClick={() => goMode('play')}>🎮 试玩</button>
          <button className={s.mode === 'edit' ? 'active edit' : ''} onClick={() => goMode('edit')}>🛠️ 编辑创作</button>
        </div>

        <div className="top-level-name" title={s.doc.id}>
          {s.mode === 'edit' ? s.draft.name : s.doc.name}
          {s.mode === 'edit' && s.dirty ? <span className="dirty-dot" title="有未保存修改">●</span> : null}
          {s.play?.won && s.mode === 'play' ? <span className="win-pill">已通关</span> : null}
        </div>
      </header>

      <main className="layout">
        <section className="board-pane">
          <div className="board-hud">
            <div className="hud-left">
              {s.mode === 'play' ? (
                s.interaction.mode !== 'normal' ? (
                  <span className="hud-chip warn">
                    {s.interaction.mode === 'couple-pick'
                      ? `挂接模式：${s.interaction.firstId ? '已选第一端，等待第二端' : '请点击第一辆端部车辆'}`
                      : '脱钩模式：请点击两车之间的连接器'}
                    <button className="hud-cancel" onClick={s.cancelInteraction}>取消 Esc</button>
                  </span>
                ) : (
                  <span className="hud-chip">
                    点击车辆选择车列 · 点击道岔操纵岔位 · 一步移动整列
                    {s.play ? ` · 第 ${s.play.seq} 次裁决` : ''}
                  </span>
                )
              ) : (
                <span className="hud-chip">
                  工具：{s.tool} · 在网格上点击/拖动绘制 · 保存工程后可在工程库重新打开
                </span>
              )}
            </div>
            <div className="hud-right">
              <span className={`idb-dot ${s.idbReady ? 'ok' : ''}`} title="IndexedDB 状态" />
              <span className="muted small">IndexedDB {s.idbReady ? '就绪' : '初始化中'}</span>
            </div>
          </div>
          <Board s={s} />
        </section>

        <aside className="side-pane">
          <nav className="tabs">
            <button
              className={s.tab === 'play' && s.mode === 'play' ? 'active' : ''}
              onClick={() => {
                goMode('play');
                s.setTab('play');
              }}
            >
              🎮 试玩操作
            </button>
            <button
              className={s.tab === 'edit' && s.mode === 'edit' ? 'active' : ''}
              onClick={() => {
                goMode('edit');
                s.setTab('edit');
              }}
            >
              🛠️ 编辑工程
            </button>
            <button className={s.tab === 'log' ? 'active' : ''} onClick={() => s.setTab('log')}>
              📜 日志归因
            </button>
            <button onClick={() => s.setModal('checks')}>🧪 自检</button>
          </nav>
          <div className="tab-content">
            {s.tab === 'play' && <PlayPanel s={s} />}
            {s.tab === 'edit' && <EditorPanel s={s} />}
            {s.tab === 'log' && <LogPanel s={s} />}
          </div>
        </aside>
      </main>

      <div className="toast-stack">
        {s.toasts.map((t) => (
          <div key={t.id} className={`toast ${t.kind}`}>
            <span className="toast-icon">{t.kind === 'error' ? '⛔' : t.kind === 'ok' ? '✅' : 'ℹ️'}</span>
            <span>{t.text}</span>
          </div>
        ))}
      </div>

      {s.modal === 'library' && <LibraryModal s={s} />}
      {s.modal === 'checks' && <ChecksModal s={s} />}
      {s.modal === 'help' && <HelpModal s={s} />}
    </div>
  );
}
