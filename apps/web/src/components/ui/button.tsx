import { forwardRef, type ButtonHTMLAttributes } from 'react';
import { cn } from '../../lib/cn';

type Variant = 'primary' | 'secondary' | 'danger' | 'quiet';

const VARIANTS: Record<Variant, string> = {
  // The one filled button in a view: the main action.
  primary: 'bg-action text-action-ink border-action hover:bg-action-hover hover:border-action-hover',
  secondary: 'bg-transparent text-ink border-line-strong hover:bg-surface-2 hover:border-[rgb(255_255_255/0.26)]',
  danger: 'bg-danger-soft text-danger border-[rgb(242_109_109/0.45)] hover:bg-[rgb(242_109_109/0.2)] hover:border-danger',
  quiet: 'bg-transparent text-ink-2 border-transparent hover:bg-surface-2 hover:text-ink',
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: Variant;
  size?: 'md' | 'sm';
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  { variant = 'secondary', size = 'md', className, type = 'button', ...rest }, ref,
) {
  return (
    <button
      ref={ref}
      type={type}
      className={cn(
        'btn inline-flex shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-sm border font-medium',
        'disabled:cursor-not-allowed disabled:opacity-45',
        size === 'md' ? 'h-10 px-4 text-body' : 'h-8 px-3 text-small',
        VARIANTS[variant],
        className,
      )}
      {...rest}
    />
  );
});
