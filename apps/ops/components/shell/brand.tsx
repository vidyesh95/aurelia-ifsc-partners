/** The Aurelia mark: a gold tile with the chemical symbol for gold (aurum). */
export function Brand() {
  return (
    <div className="flex items-center gap-2.5">
      <span
        aria-hidden
        className="flex size-8 items-center justify-center rounded-md bg-accent text-sm font-bold tracking-tight text-accent-fg"
      >
        Au
      </span>
      <div className="leading-tight">
        <div className="text-sm font-semibold text-fg">Aurelia Ops</div>
        <div className="text-2xs text-subtle">IFSC Partners</div>
      </div>
    </div>
  );
}
