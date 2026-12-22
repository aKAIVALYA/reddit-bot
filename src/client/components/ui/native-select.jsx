import { cn } from '@/lib/utils';

export function NativeSelect({ className, ...props }) {
  return (
    <select
      className={cn(
        'h-9 rounded-md border bg-background px-2 text-sm outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50',
        className,
      )}
      {...props}
    />
  );
}
