import React, { useEffect, useRef, useState } from "react";
import type { RuleConfig, RuleKey } from "../types";
import { RULE_BAR, type RuleGroup } from "../utils/ruleSwitches";

interface RuleSwitchesProps {
  rules: RuleConfig;
  onSetRules: (keys: RuleKey[], enabled: boolean) => void;
}

export const RuleSwitches: React.FC<RuleSwitchesProps> = ({ rules, onSetRules }) => (
  <div className="rule-switches">
    {RULE_BAR.map((entry) =>
      "items" in entry ? (
        <RuleGroupSwitch key={entry.id} group={entry} rules={rules} onSetRules={onSetRules} />
      ) : (
        <label key={entry.key} className="rule-chip" title={entry.hint} data-testid={`rule-${entry.key}`}>
          <input
            type="checkbox"
            aria-label={entry.label}
            checked={rules[entry.key]}
            onChange={(e) => onSetRules([entry.key], e.target.checked)}
          />
          <span>{entry.label}</span>
        </label>
      )
    )}
  </div>
);

const RuleGroupSwitch: React.FC<RuleSwitchesProps & { group: RuleGroup }> = ({
  group,
  rules,
  onSetRules,
}) => {
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const keys = group.items.map((i) => i.key);
  const on = keys.filter((k) => rules[k]).length;
  const all = on === keys.length;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: Event) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onWindowBlur = () => setOpen(false);
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.stopPropagation();
      setOpen(false);
      triggerRef.current?.focus();
    };
    window.addEventListener("pointerdown", onPointerDown, true);
    window.addEventListener("mousedown", onPointerDown, true);
    window.addEventListener("blur", onWindowBlur);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("pointerdown", onPointerDown, true);
      window.removeEventListener("mousedown", onPointerDown, true);
      window.removeEventListener("blur", onWindowBlur);
      window.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div className="rule-group" ref={rootRef} data-testid={`rule-group-${group.id}`}>
      <label className="rule-chip" title={group.items.map((i) => i.label).join("、")}>
        <input
          type="checkbox"
          aria-label={group.label}
          checked={all}
          ref={(el) => {
            if (el) el.indeterminate = on > 0 && !all;
          }}
          onChange={() => onSetRules(keys, !all)}
        />
        <span>{group.label}</span>
      </label>
      <button
        ref={triggerRef}
        type="button"
        className="rule-group-trigger"
        aria-expanded={open}
        aria-label={`${group.label}，已开启 ${on} 项，共 ${keys.length} 项，展开单独选择`}
        onClick={() => setOpen((v) => !v)}
      >
        {on}/{keys.length} <span aria-hidden="true">▾</span>
      </button>
      {open && (
        <div className="rule-menu" role="group" aria-label={group.label}>
          {group.items.map((item) => (
            <label key={item.key} className="rule-menu-item" data-testid={`rule-${item.key}`}>
              <input
                type="checkbox"
                aria-label={item.label}
                checked={rules[item.key]}
                onChange={(e) => onSetRules([item.key], e.target.checked)}
              />
              <span>{item.label}</span>
              <span className="rule-menu-hint">{item.hint}</span>
            </label>
          ))}
        </div>
      )}
    </div>
  );
};
