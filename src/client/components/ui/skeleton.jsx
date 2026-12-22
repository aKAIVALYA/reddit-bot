import { cn } from '@/lib/utils';

export function Skeleton({ className, ...props }) {
  return <div className={cn('animate-pulse rounded-md bg-secondary motion-reduce:animate-none', className)} {...props} />;
}
