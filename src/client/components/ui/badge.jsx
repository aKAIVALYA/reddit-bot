import { cn } from '@/lib/utils';

export function Badge({ className, ...props }) {
  return (
    <span
      className={cn(
        'inline-flex w-fit shrink-0 items-center rounded bg-secondary px-2 py-0.5 text-sm font-semibold whitespace-nowrap text-secondary-foreground',
        className,
      )}
      {...props}
    />
  );
}
