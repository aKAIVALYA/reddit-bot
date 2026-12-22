import { useEffect, useState } from 'react';
import { getWebViewMode, navigateTo, requestExpandedMode } from '@devvit/web/client';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect } from '@/components/ui/native-select';
import { Skeleton } from '@/components/ui/skeleton';

/** Keep "pi-scout" on one line. */
const whole = (text) => text.replace(/\bpi-(?=\w)/g, 'pi\u2011');

const ago = (time) => {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'now';
  if (minutes < 60) return `${minutes} min`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h`;
  return `${Math.floor(minutes / 1440)} d`;
};

/** Read the dashboard now, then again every 10 seconds. */
function useDashboard() {
  const [data, setData] = useState(null);
  const [offline, setOffline] = useState(false);
  useEffect(() => {
    const load = async () => {
      try {
        const res = await fetch('/api/dashboard');
        if (!res.ok) throw new Error(res.status);
        setData(await res.json());
        setOffline(false);
      } catch {
        setOffline(true);
      }
    };
    load();
    const timer = setInterval(load, 10_000);
    return () => clearInterval(timer);
  }, []);
  return { data, offline };
}

function Status({ data, offline }) {
  const live = !offline && Date.now() - data.lastScan < 6.5 * 3_600_000; // scans run every 6 hours
  const when = ago(data.lastScan);
  let text = `Last scan ${when === 'now' ? 'just now' : `${when} ago`}`;
  if (!data.lastScan) text = 'Waiting for the first scan';
  else if (data.waiting) text += `, AI has ${data.waiting} posts left to read`;
  return (
    <p className="flex items-center gap-2 text-sm text-muted-foreground">
      <span className={`size-2 rounded-full ${live ? 'bg-primary' : 'bg-muted-foreground/50'}`} />
      {text}
    </p>
  );
}

function Lead({ lead, place }) {
  return (
    <li className="flex gap-4 border-b py-5 last:border-0">
      {place && <span className="w-6 shrink-0 text-2xl leading-7 font-semibold text-primary">{place}</span>}
      <div className="min-w-0 flex-1 space-y-1.5">
        <button
          type="button"
          onClick={() => navigateTo(lead.url)}
          className="cursor-pointer text-left text-base leading-snug font-medium break-words underline-offset-4 outline-none hover:underline focus-visible:underline"
        >
          {lead.title}
        </button>
        <p className="text-sm text-muted-foreground">{whole(lead.why)}</p>
        <p className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <Badge>{lead.product}</Badge>
          <span>r/{lead.sub}</span>
          <span>{ago(lead.at)}</span>
          <span>Score {lead.score}</span>
        </p>
      </div>
    </li>
  );
}

/** Small view inside the Reddit feed. It must not scroll. */
function Preview({ data, offline }) {
  const best = data.top[0];
  return (
    <main className="flex h-dvh flex-col justify-between gap-6 overflow-hidden p-6">
      <div className="space-y-1">
        <h1 className="text-xl font-semibold">Lead Radar</h1>
        <Status data={data} offline={offline} />
      </div>
      {best ? (
        <div className="space-y-2">
          <p className="text-sm font-medium text-primary">Best lead now</p>
          <p className="line-clamp-3 text-lg leading-snug font-medium">{best.title}</p>
          <p className="line-clamp-3 text-sm text-muted-foreground">{whole(best.why)}</p>
        </div>
      ) : (
        <p className="text-muted-foreground">No leads yet. They show up after the first scan.</p>
      )}
      <Button onClick={(event) => requestExpandedMode(event.nativeEvent, 'default')}>Open dashboard</Button>
    </main>
  );
}

function Dashboard({ data, offline }) {
  const [product, setProduct] = useState('');
  const topIds = new Set(data.top.map((l) => l.id));
  const others = data.leads.filter((l) => !topIds.has(l.id));
  const products = [...new Set(others.map((l) => l.product))].sort();
  const leads = product ? others.filter((l) => l.product === product) : others;

  return (
    <main className="mx-auto max-w-2xl space-y-10 px-5 py-8">
      <header className="space-y-1">
        <h1 className="text-2xl font-semibold">Lead Radar</h1>
        <Status data={data} offline={offline} />
        <p className="text-sm text-muted-foreground">
          Today: {data.today.posts} posts read, {data.today.leads} matched, from {data.subreddits} subreddits.
        </p>
      </header>

      {data.errors.length > 0 && (
        <section role="alert" className="space-y-1 rounded-md bg-muted p-4 text-sm">
          <p className="font-medium">Needs a fix</p>
          {data.errors.map((error) => (
            <p key={error} className="break-words text-muted-foreground">{error}</p>
          ))}
        </section>
      )}

      <section>
        <h2 className="text-lg font-semibold">Top 5, last 24 hours</h2>
        {data.top.length ? (
          <ol>{data.top.map((lead, i) => <Lead key={lead.id} lead={lead} place={i + 1} />)}</ol>
        ) : (
          <p className="py-5 text-sm text-muted-foreground">Nothing yet. New leads show up here and in Telegram.</p>
        )}
      </section>

      {others.length > 0 && (
        <section>
          <div className="flex items-center justify-between gap-4">
            <h2 className="text-lg font-semibold">Other matches</h2>
            <NativeSelect
              aria-label="Filter by product"
              value={product}
              onChange={(event) => setProduct(event.target.value)}
            >
              <option value="">All products</option>
              {products.map((name) => <option key={name}>{name}</option>)}
            </NativeSelect>
          </div>
          <ul>{leads.map((lead) => <Lead key={lead.id} lead={lead} />)}</ul>
        </section>
      )}
    </main>
  );
}

export default function App() {
  const { data, offline } = useDashboard();
  if (!data) {
    return (
      <main className="mx-auto max-w-2xl space-y-4 p-6">
        {offline ? <p>The dashboard did not load. It tries again every 10 seconds.</p> : (
          <>
            <Skeleton className="h-7 w-40" />
            <Skeleton className="h-20 w-full" />
            <Skeleton className="h-20 w-full" />
          </>
        )}
      </main>
    );
  }
  const View = getWebViewMode() === 'inline' ? Preview : Dashboard;
  return <View data={data} offline={offline} />;
}
