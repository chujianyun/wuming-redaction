import { useState } from "react";
import type { RestoreBatch } from "../hooks/useRestoreBatch";

type Props = {
  batch: RestoreBatch;
  count: number;
  onPick: () => void;
  onSave: () => void;
  onClearDocs?: () => void;
};

export function RestoreKeyBar({batch:b, count, onPick, onSave, onClearDocs}: Props) {
  const target = b.target;
  const label = b.saved?.path.split(/[\\/]/).pop() || b.key?.label;
  // Empty queue without an active key shows the centered empty workspace instead of premature key picker (#134).
  if (count === 0 && !b.key && !b.changing && !target) {
    return null;
  }
  if (b.key && !b.changing) {
    if (b.lost || b.conflict) return (
      <div className="gate-bar" data-testid="restore-conflict" role="alert">
        <span>{b.lost ? "钥匙文件已移动或内容有变。请重新保存或找回原钥匙。"
          : b.ambiguous ? "当前钥匙中有重复标记对应多个原词，无法准确还原。请更换正确的 .wmap 钥匙，或清空队列重新导入。"
          : b.newDirectory ? "新增稿件来自其他目录。请确认本批都用同一把钥匙。"
          : "另一份对照表使用了相同编号。已暂停还原，请核对本批钥匙。"}</span>
        <div className="gate-actions">
          {b.lost ? <button className="btn btn-sm" onClick={onSave}>重新保存</button>
            : !b.ambiguous && <button className="btn btn-sm" onClick={b.accept}>继续用「{label}」</button>}
          <button className="btn btn-sm btn-primary" onClick={b.choose}>{b.lost ? "找回原钥匙" : "换钥匙"}</button>
          {b.ambiguous && onClearDocs && (
            <button
              type="button"
              className="btn btn-sm"
              data-testid="restore-conflict-clear-btn"
              onClick={onClearDocs}
            >
              清空队列
            </button>
          )}
        </div>
      </div>
    );
    return null;
  }
  if (b.changing && b.key && !b.saved && !b.ambiguous) return (
    <div className="gate-bar" role="alert">
      <span>当前钥匙尚未保存。请先保存，以免换钥匙后无法还原。</span>
      <div className="gate-actions">
        <button className="btn btn-sm btn-primary" onClick={onSave}>保存钥匙</button>
        <button className="btn btn-sm" onClick={b.cancel}>取消换钥匙</button>
      </div>
    </div>
  );
  if (target) return <Unlock key={target.path} batch={b} count={count} onPick={onPick} onSave={onSave} />;
  const hasOptions = b.files.length > 0 || b.options.length > 0;
  const choose = hasOptions || b.choosing;
  return (
    <div className={`gate-bar ${b.status.tone} restore-key-choice`} data-testid="restore-status">
      <span>{b.key ? `换钥匙后将重算本批 ${count} 份` : hasOptions
        ? "请核对本批钥匙" : b.status.text}</span>
      <div className="gate-actions">
        {b.files.length > 0 &&
          <select className="input" value="" aria-label="选择候选钥匙"
            onChange={e => { if (e.target.value) b.offer([b.files[Number(e.target.value)]]); }}>
            <option value="">候选钥匙（{b.files.length}）</option>
            {b.files.map((f,i) => <option value={i} key={f.path}>
              {f.path} · {f.totalDocTokens ? `${f.matchedTokens}/${f.totalDocTokens} 个编号` : f.relationLabel}
            </option>)}
          </select>}
        {b.options.map(option => <button className="btn btn-sm" key={option.kind} disabled={b.busy}
          onClick={() => void b.unlock("", option)}>用{option.label}（{option.mappings.length} 条）</button>)}
        <button className="btn btn-sm btn-primary" data-testid="restore-import-key-btn"
          onClick={onPick}>{choose ? "从本机选择…" : "选择钥匙"}</button>
        {b.changing && <button className="btn btn-sm" onClick={b.cancel}>取消</button>}
      </div>
      {b.error && <span role="alert">{b.error}</span>}
    </div>
  );
}

function Unlock({batch:b, count}: Props) {
  const [password, setPassword] = useState("");
  const file = b.target!;
  return (
    <form className="wmap-match-bar" data-testid="restore-auto-wmap-bar"
      onSubmit={e => {
        e.preventDefault();
        if (!password.trim() || b.busy) return;
        const input = e.currentTarget.querySelector("input");
        setPassword("");
        void b.unlock(password.trim()).then(() => input?.focus());
      }}>
      <div className="wmap-match-info">
        <span className="wmap-match-badge">{b.key ? `重算本批 ${count} 份` : b.changing ? "已选择" : "匹配钥匙"}</span>
        <span className="wmap-match-text" title={file.path}>{file.fileName} · {file.relationLabel}
          {file.totalDocTokens > 0 && ` · 本份命中 ${file.matchedTokens}/${file.totalDocTokens} 个编号`}</span>
      </div>
      {b.error && <span role="alert">{b.error}</span>}
      <div className="wmap-match-actions">
        <input className="input" type="password" aria-label="钥匙口令" placeholder="输入钥匙口令"
          data-testid="passphrase-input" autoComplete="off" autoFocus={b.changing || document.activeElement?.tagName !== "TEXTAREA"}
          value={password} onChange={e => setPassword(e.target.value)} />
        <button className="btn btn-sm btn-primary" data-testid="passphrase-confirm-btn"
          disabled={b.busy || !password.trim()}>{b.busy ? "核对中…" : "解锁还原"}</button>
        <button type="button" className="btn btn-sm" onClick={b.choose}>换钥匙</button>
        <button type="button" className="btn btn-sm btn-ghost" onClick={b.changing ? b.cancel : b.ignore}>
          {b.changing ? "取消" : "忽略"}
        </button>
      </div>
    </form>
  );
}

export function RestoreKeyTools({batch:b, onSave}: Pick<Props, "batch" | "onSave">) {
  const [more, setMore] = useState(false);
  if (!b.key || b.conflict || b.lost || b.changing) return null;
  return (
    <>
      <span className="pane-meta" data-testid="restore-key-note" title={b.saved?.path}>
        {b.saved ? `已载入钥匙：${b.saved.path.split(/[\\/]/).pop()}（${b.mappings.length} 条）`
          : b.key.kind === "history" ? "历史记录会过期，要长期用请保存钥匙"
          : `${b.key.label} · 退出前请保存钥匙`}
      </span>
      <div className="gate-actions">
        {!b.saved && <button className="btn btn-sm btn-primary" onClick={onSave}>保存钥匙</button>}
        <button className="btn btn-sm" onClick={b.choose}>换钥匙</button>
        {b.saved && (more
          ? <button className="btn btn-sm" onClick={() => { setMore(false); onSave(); }}>另存钥匙…</button>
          : <button className="btn btn-sm btn-ghost" onClick={() => setMore(true)}>更多 ⋯</button>)}
      </div>
    </>
  );
}
