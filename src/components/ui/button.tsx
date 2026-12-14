import * as React from 'react';
import { cva, type VariantProps } from 'class-variance-authority';
import { cn } from '../../lib/utils';

export const buttonVariants = cva(
  'inline-flex items-center justify-center gap-1.5 whitespace-nowrap rounded-md text-xs font-medium transition-colors focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-cyan-500 disabled:pointer-events-none disabled:opacity-50',
  {
    variants: {
      variant: {
        default:
          'bg-cyan-500 text-slate-950 font-semibold hover:bg-cyan-400',
        secondary:
          'border border-slate-800 bg-slate-900 text-slate-200 hover:border-slate-700 hover:bg-slate-800 hover:text-white',
        outline:
          'border border-slate-700 bg-transparent text-slate-200 hover:border-slate-600 hover:bg-slate-800/70 hover:text-white',
        ghost:
          'text-slate-400 hover:bg-slate-800/80 hover:text-slate-100',
        destructive:
          'border border-rose-500/40 bg-rose-500/15 text-rose-200 hover:bg-rose-500/25',
        success:
          'border border-emerald-500/45 bg-emerald-500/15 text-emerald-200 hover:bg-emerald-500/25',
        warning:
          'border border-amber-500/45 bg-amber-500/15 text-amber-200 hover:bg-amber-500/25',
      },
      size: {
        default: 'h-8 px-3 py-1.5',
        sm: 'h-7 px-2.5 text-[11px]',
        xs: 'h-6 px-2 text-[10px]',
        icon: 'h-7 w-7 p-0',
        'icon-sm': 'h-6 w-6 p-0',
      },
    },
    defaultVariants: {
      variant: 'secondary',
      size: 'sm',
    },
  }
);

export interface ButtonProps
  extends React.ButtonHTMLAttributes<HTMLButtonElement>,
    VariantProps<typeof buttonVariants> {}

export const Button = React.forwardRef<HTMLButtonElement, ButtonProps>(
  ({ className, variant, size, ...props }, ref) => (
    <button
      ref={ref}
      className={cn(buttonVariants({ variant, size }), className)}
      {...props}
    />
  )
);
Button.displayName = 'Button';

