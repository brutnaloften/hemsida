import { cn } from '@/lib/utils';

/** The pieces that the filter forms of the decision and motion lists share. */
export const selectClass =
  'h-10 max-w-full rounded border border-input bg-background px-3 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring';
export const labelClass = 'text-xs font-semibold uppercase tracking-wider text-muted-foreground';

export function Chips<T extends string>({
  legend,
  options,
  selected,
  onSelect,
}: {
  legend: string;
  options: { value: T; label: string }[];
  selected: T;
  onSelect: (value: T) => void;
}) {
  return (
    <div role="group" aria-label={legend} className="flex flex-wrap items-center gap-1.5">
      <span aria-hidden="true" className={cn(labelClass, 'mr-1')}>
        {legend}
      </span>
      {options.map((o) => (
        <button
          key={o.value}
          type="button"
          aria-pressed={selected === o.value}
          onClick={() => onSelect(o.value)}
          className={cn(
            'rounded min-h-9 border-[1.5px] px-2.5 text-[0.8125rem] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2',
            selected === o.value
              ? 'border-foreground bg-foreground text-background'
              : 'border-border hover:bg-accent',
          )}
        >
          {o.label}
        </button>
      ))}
    </div>
  );
}
