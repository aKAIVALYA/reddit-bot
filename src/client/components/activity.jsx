import { useState } from 'react';

const DAY = 86_400_000;
const clock = (time) => new Date(time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });

/** Posts read in the last 24 hours. One bar is half an hour. A white pin marks a lead. */
export function Activity({ bars, className = 'h-28' }) {
  const [active, setActive] = useState(null);
  const start = Date.now() - DAY;
  const step = DAY / bars.length;
  const most = Math.max(1, ...bars.map(([read]) => read));
  const total = bars.reduce((sum, [read]) => sum + read, 0);
  const leads = bars.reduce((sum, [, lead]) => sum + lead, 0);

  let note = 'Tap or point at a bar for its half hour.';
  if (active !== null) {
    const [read, lead] = bars[active];
    const from = start + active * step;
    note = `${clock(from)} to ${clock(from + step)}: ${read} posts, ${lead} ${lead === 1 ? 'lead' : 'leads'}`;
  }

  return (
    <figure>
      <div
        role="img"
        aria-label={`Posts read in the last 24 hours: ${total}. Leads: ${leads}.`}
        className={`flex items-stretch ${className}`}
        onPointerLeave={() => setActive(null)}
      >
        {bars.map(([read, lead], i) => (
          <div
            key={i}
            className="flex min-w-0 flex-1 flex-col items-center justify-end gap-1 px-px"
            onPointerEnter={() => setActive(i)}
            onPointerDown={() => setActive(i)}
          >
            {lead > 0 && <span className="size-2 shrink-0 rounded-full bg-white" />}
            <span
              className={`w-full rounded-t-[3px] transition-[height] duration-500 motion-reduce:transition-none ${active === i ? 'bg-white/80' : 'bg-white/40'}`}
              style={{ height: read ? `max(3px, ${(read / most) * 80}%)` : '1px' }}
            />
          </div>
        ))}
      </div>
      <figcaption className="mt-2 text-sm text-white/90">
        <span className="flex justify-between">
          <span>{clock(start)}</span>
          <span className="max-sm:hidden">{clock(start + DAY / 2)}</span>
          <span>Now</span>
        </span>
        <span className="mt-3 flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
          <span className="flex items-center gap-4">
            <span className="flex items-center gap-2"><span className="h-3 w-2 rounded-t-[2px] bg-white/40" />Posts read</span>
            <span className="flex items-center gap-2"><span className="size-2 rounded-full bg-white" />Lead found</span>
          </span>
          <span className="max-sm:w-full">{note}</span>
        </span>
      </figcaption>
    </figure>
  );
}
