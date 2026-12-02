import { Monitor, Moon, Sun } from "lucide-react";
import type { ThemeMode } from "../theme";

const THEME_OPTIONS: Array<{ value: ThemeMode; label: string; icon: typeof Sun }> = [
  { value: "light", label: "Light", icon: Sun },
  { value: "dark", label: "Dark", icon: Moon },
  { value: "auto", label: "Auto", icon: Monitor },
];

/**
 * Compact segmented control for switching between light, dark, and system-auto themes.
 */
export function ThemeSelector({
  theme,
  onChange,
  showLabels = false,
}: {
  theme: ThemeMode;
  onChange: (mode: ThemeMode) => void;
  showLabels?: boolean;
}) {
  return (
    <div
      role="radiogroup"
      aria-label="Color theme"
      className="inline-flex items-center rounded-lg bg-slate-100 dark:bg-slate-800 p-1 text-xs font-medium"
    >
      {THEME_OPTIONS.map(({ value, label, icon: Icon }) => {
        const active = theme === value;
        return (
          <button
            key={value}
            type="button"
            role="radio"
            aria-checked={active}
            aria-label={`${label} theme`}
            title={`${label} theme`}
            onClick={() => onChange(value)}
            className={`${
              showLabels
                ? "inline-flex h-8 items-center gap-1.5 rounded-md px-3 transition"
                : "inline-flex h-6 w-7 items-center justify-center rounded-md transition"
            } ${
              active
                ? "bg-white dark:bg-slate-700 text-slate-900 dark:text-slate-100 shadow-xs"
                : "text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-slate-200"
            }`}
          >
            <Icon className="h-3.5 w-3.5" />
            {showLabels && <span>{label}</span>}
          </button>
        );
      })}
    </div>
  );
}
