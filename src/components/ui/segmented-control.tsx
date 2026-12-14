import * as React from 'react';
import { cn } from '../../lib/utils';

export interface SegmentedOption<T extends string> {
  value: T;
  label: string;
  title?: string;
}

interface SegmentedControlProps<T extends string> {
  value: T;
  options: SegmentedOption<T>[];
  onChange: (value: T) => void;
  disabled?: boolean;
  className?: string;
  size?: 'xs' | 'sm';
}

export function SegmentedControl<T extends string>({
  value,
  options,
  onChange,
  disabled,
  className,
  size = 'xs',
}: SegmentedControlProps<T>): React.ReactElement {
  return (
    <div
      className={cn(
        'inline-flex items-center rounded-md border border-slate-800 bg-slate-950/90 p-0.5',
        className
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            disabled={disabled}
            title={opt.title}
            onClick={() => onChange(opt.value)}
            className={cn(
              'rounded px-2 py-0.5 font-medium transition-colors disabled:opacity-50',
              size === 'xs' ? 'text-[10px]' : 'text-[11px]',
              active
                ? 'bg-slate-800 text-cyan-300 ring-1 ring-slate-700'
                : 'text-slate-400 hover:text-slate-200'
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}

