import { useRef, type ButtonHTMLAttributes, type ReactNode } from "react";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");
export { cx };

export function IconButton({ active, className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { active?: boolean }) {
  return (
    <button
      type="button"
      className={cx(
        "grid h-6 w-6 place-items-center rounded-xs border text-fg-2 transition-colors duration-75 disabled:opacity-30 disabled:hover:bg-transparent",
        active ? "border-line-strong bg-raised text-fg" : "border-transparent hover:bg-hover hover:text-fg",
        className,
      )}
      {...rest}
    />
  );
}

export function Button({ variant = "outline", className, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { variant?: "outline" | "primary" | "ghost" }) {
  return (
    <button
      type="button"
      className={cx(
        "inline-flex h-6 items-center gap-1.5 rounded-xs border px-2 text-xs font-medium transition-colors duration-75 disabled:opacity-35",
        variant === "primary" && "border-accent bg-accent text-white hover:border-accent-hi hover:bg-accent-hi disabled:hover:bg-accent",
        variant === "outline" && "border-line text-fg-2 hover:border-line-strong hover:text-fg",
        variant === "ghost" && "border-transparent text-fg-2 hover:bg-hover hover:text-fg",
        className,
      )}
      {...rest}
    />
  );
}

/** Small square flag button used on track headers (M / S / lock). */
export function Flag({ on, tone, children, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { on: boolean; tone: "gold" | "solo" | "neutral" }) {
  const onCls = { gold: "border-gold bg-gold text-black", solo: "border-fg-2 bg-fg-2 text-void", neutral: "border-fg-3 bg-line-strong text-fg" }[tone];
  return (
    <button
      type="button"
      className={cx("grid h-5 w-5 place-items-center rounded-xs border font-mono text-[10px] font-medium transition-colors duration-75", on ? onCls : "border-line text-fg-3 hover:border-line-strong hover:text-fg-2")}
      {...rest}
    >
      {children}
    </button>
  );
}

/** Keyboard shortcut rendered as small keycaps: <Kbd keys={["Ctrl", "E"]} />. */
export function Kbd({ keys }: { keys: string[] }) {
  return (
    <span className="inline-flex items-center gap-0.5 align-middle">
      {keys.map((k) => (
        <kbd key={k} className="kbd">
          {k}
        </kbd>
      ))}
    </span>
  );
}

export function Section({ title, children, right }: { title: string; children: ReactNode; right?: ReactNode }) {
  return (
    <section className="border-b border-line px-3 py-2.5">
      <header className="mb-2 flex h-4 items-center justify-between">
        <h3 className="label-sm">{title}</h3>
        {right}
      </header>
      <div className="flex flex-col gap-1.5">{children}</div>
    </section>
  );
}

export function Row({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="grid min-h-6 grid-cols-[84px_minmax(0,1fr)] items-center gap-2">
      <span className="truncate text-xs text-fg-3">{label}</span>
      <div className="flex min-w-0 items-center gap-1.5">{children}</div>
    </div>
  );
}

const inputCls =
  "h-6 w-full min-w-0 rounded-xs border border-line bg-void px-1.5 text-xs text-fg outline-none hover:border-line-strong focus:border-accent";

export function TextInput(props: React.InputHTMLAttributes<HTMLInputElement>) {
  return <input {...props} className={cx(inputCls, props.className)} />;
}

export function Select<T extends string | number>({ value, options, onChange, disabled }: { value: T; options: { value: T; label: string }[]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <select
      disabled={disabled}
      value={String(value)}
      onChange={(e) => {
        const o = options.find((x) => String(x.value) === e.target.value);
        if (o) onChange(o.value);
      }}
      className={cx(inputCls, "appearance-none bg-[length:8px] pr-5 disabled:opacity-40")}
      style={{ backgroundImage: "linear-gradient(45deg,transparent 50%,#71717a 50%),linear-gradient(135deg,#71717a 50%,transparent 50%)", backgroundPosition: "calc(100% - 10px) 10px, calc(100% - 6px) 10px", backgroundSize: "4px 4px", backgroundRepeat: "no-repeat" }}
    >
      {options.map((o) => (
        <option key={String(o.value)} value={String(o.value)} className="bg-panel">
          {o.label}
        </option>
      ))}
    </select>
  );
}

/**
 * Numeric field with a draggable label-style scrubber, as in pro compositors.
 * Drag horizontally on the field to scrub; click to type.
 */
export function NumberField({
  value,
  onChange,
  step = 1,
  min = -Infinity,
  max = Infinity,
  precision = 0,
  suffix,
  disabled,
}: {
  value: number;
  onChange: (v: number) => void;
  step?: number;
  min?: number;
  max?: number;
  precision?: number;
  suffix?: string;
  disabled?: boolean;
}) {
  const drag = useRef<{ x: number; v: number; moved: boolean } | null>(null);
  const clamp = (v: number) => Math.min(max, Math.max(min, Number(v.toFixed(precision))));
  return (
    <div className="relative w-full min-w-0">
      <input
        disabled={disabled}
        key={value}
        defaultValue={value.toFixed(precision)}
        className={cx(inputCls, "tnum cursor-ew-resize pr-6 text-right focus:cursor-text disabled:opacity-40")}
        onPointerDown={(e) => {
          if (document.activeElement === e.currentTarget) return;
          e.preventDefault();
          e.currentTarget.setPointerCapture(e.pointerId);
          drag.current = { x: e.clientX, v: value, moved: false };
        }}
        onPointerMove={(e) => {
          const d = drag.current;
          if (!d) return;
          const dx = e.clientX - d.x;
          if (Math.abs(dx) > 2) d.moved = true;
          if (d.moved) onChange(clamp(d.v + Math.round(dx / 2) * step * (e.shiftKey ? 10 : 1)));
        }}
        onPointerUp={(e) => {
          const d = drag.current;
          drag.current = null;
          if (d && !d.moved) {
            e.currentTarget.focus();
            e.currentTarget.select();
          }
        }}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.currentTarget.blur();
          if (e.key === "ArrowUp" || e.key === "ArrowDown") {
            e.preventDefault();
            onChange(clamp(value + (e.key === "ArrowUp" ? step : -step) * (e.shiftKey ? 10 : 1)));
          }
        }}
        onBlur={(e) => {
          const v = Number(e.currentTarget.value);
          if (Number.isFinite(v) && v !== value) onChange(clamp(v));
          else e.currentTarget.value = value.toFixed(precision);
        }}
      />
      {suffix && <span className="pointer-events-none absolute top-1/2 right-1.5 -translate-y-1/2 font-mono text-[10px] text-fg-4">{suffix}</span>}
    </div>
  );
}

export function Switch({ on, onChange, label }: { on: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <button type="button" onClick={() => onChange(!on)} className="flex h-6 items-center gap-2 text-xs text-fg-2 hover:text-fg">
      <span className={cx("relative h-3 w-6 rounded-sm border transition-colors duration-100", on ? "border-accent bg-accent" : "border-line-strong bg-void")}>
        <span className={cx("absolute top-px left-px h-2 w-2 rounded-xs transition-[translate,background-color] duration-100 ease-[cubic-bezier(0.22,1,0.36,1)]", on ? "translate-x-3 bg-white" : "bg-fg-3")} />
      </span>
      {label}
    </button>
  );
}
