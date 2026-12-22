import { useCallback, useEffect, useState } from 'react';
import { getWebViewMode, navigateTo, requestExpandedMode } from '@devvit/web/client';
import { Activity } from '@/components/activity';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';

/** Keep "pi-scout" on one line. */
const whole = (text) => text.replace(/\bpi-(?=\w)/g, 'pi\u2011');
const number = (n) => n.toLocaleString();

const ago = (time) => {
  const minutes = Math.floor((Date.now() - time) / 60_000);
  if (minutes < 1) return 'just now';
  if (minutes < 60) return `${minutes} min ago`;
  if (minutes < 1440) return `${Math.floor(minutes / 60)} h ago`;
  return `${Math.floor(minutes / 1440)} d ago`;
};

// Same bands as the score rules in src/server/prompts.js.
const fit = (score) => {
  if (score >= 90) return 'Asks for a tool';
  return score >= 70 ? 'Clear problem' : 'Worth joining';
};

/** Read the dashboard now, then again every 10 seconds. */
function useDashboard() {
  const [data, setData] = useState(null);
  const [offline, setOffline] = useState(false);
  const [scan, setScan] = useState({ busy: false, note: '' });

  const load = useCallback(async () => {
    try {
      const res = await fetch('/api/dashboard');
      if (!res.ok) throw new Error(res.status);
      setData(await res.json());
      setOffline(false);
    } catch {
      setOffline(true);
    }
  }, []);

  useEffect(() => {
    load();
    const timer = setInterval(load, 10_000);
    return () => clearInterval(timer);
  }, [load]);

  const startScan = async () => {
    setScan({ busy: true, note: '' });
    let note = '';
    try {
      const res = await fetch('/api/scan', { method: 'POST' });
      const body = await res.json();
      if (res.ok) setData(body);
      else note = body.message ?? 'The scan did not start.';
    } catch {
      note = 'The scan did not finish. Try again in a minute.';
    }
    setScan({ busy: false, note });
  };

  return { data, offline, scan, startScan };
}

function headline({ lastScan, read, matched, waiting }) {
  if (!lastScan) return 'No scan yet. Start one to see posts come in.';
  if (!read) return 'The last scan found no new posts.';
  if (waiting) return `${number(read)} posts came in. AI has ${number(waiting)} left to read.`;
  if (!matched) return `${number(read)} posts read. None worth a reply yet.`;
  return `${number(matched)} of ${number(read)} posts ${matched === 1 ? 'is' : 'are'} worth a reply.`;
}

function Band({ data, offline, scan, startScan }) {
  return (
    <header className="bg-band text-white">
      <div className="mx-auto max-w-6xl px-5 pt-5 pb-7 sm:px-8">
        <div className="flex items-center justify-between gap-4">
          <p className="text-base font-bold">Lead Radar</p>
          <Button variant="band" size="sm" disabled={scan.busy} onClick={startScan}>
            {scan.busy ? 'Scanning' : 'Scan now'}
          </Button>
        </div>
        <h1 className="mt-8 max-w-[22ch] text-3xl leading-[1.08] font-bold tracking-tight text-balance sm:text-5xl">
          {headline(data)}
        </h1>
        <p className="mt-3 mb-8 text-white/90" role="status">
          {scan.note ||
            (offline && 'Connection lost. Trying again every 10 seconds.') ||
            (data.lastScan ? `Last scan ${ago(data.lastScan)}. ` : '') +
              `${data.subreddits} subreddits, every 6 hours.`}
        </p>
        <Activity bars={data.bars} />
      </div>
    </header>
  );
}

function PostLink({ url, className, children }) {
  return (
    <button
      type="button"
      onClick={() => navigateTo(url)}
      className={`cursor-pointer text-left break-words underline-offset-4 outline-none hover:underline focus-visible:underline ${className}`}
    >
      {children}
    </button>
  );
}

function Lead({ lead, place }) {
  const first = place === 1;
  return (
    <li className={`flex gap-4 border-b last:border-0 ${first ? 'pt-2 pb-7' : 'py-5'}`}>
      {place && <span className="w-5 shrink-0 text-lg leading-7 font-bold text-primary tabular-nums">{place}</span>}
      <div className="min-w-0 flex-1">
        <PostLink
          url={lead.url}
          className={first ? 'text-2xl leading-tight font-bold tracking-tight text-balance' : 'text-lg leading-snug font-semibold'}
        >
          {lead.title}
        </PostLink>
        <p className={`mt-1.5 max-w-[65ch] text-muted-foreground ${first ? 'text-lg leading-relaxed' : ''}`}>{whole(lead.why)}</p>
        <p className="mt-3 flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm text-muted-foreground">
          <Badge className="text-primary">{lead.product}</Badge>
          <span className="font-semibold text-foreground">{fit(lead.score)}, {lead.score}</span>
          <span>r/{lead.sub}</span>
          <span>{ago(lead.at)}</span>
        </p>
      </div>
    </li>
  );
}

function Leads({ data }) {
  const [product, setProduct] = useState('');
  const counts = Map.groupBy ? Map.groupBy(data.leads, (l) => l.product) : new Map();
  const topIds = new Set(data.top.map((l) => l.id));
  const others = data.leads.filter((l) => !topIds.has(l.id));
  const filtered = data.leads.filter((l) => l.product === product);

  if (!data.leads.length) {
    return (
      <p className="max-w-[45ch] py-4 text-lg text-muted-foreground">
        {data.waiting ? 'AI is reading the new posts now. Leads show up here first.' : 'Leads show up here after a scan, best one first.'}
      </p>
    );
  }
  return (
    <>
      {counts.size > 1 && (
        <div className="-mx-1 mb-4 flex flex-wrap gap-1" role="group" aria-label="Filter by product">
          <Button variant="toggle" size="sm" aria-pressed={!product} onClick={() => setProduct('')}>All {data.leads.length}</Button>
          {[...counts].map(([name, list]) => (
            <Button key={name} variant="toggle" size="sm" aria-pressed={product === name} onClick={() => setProduct(name)}>
              {name} {list.length}
            </Button>
          ))}
        </div>
      )}
      {product ? (
        <ul>{filtered.map((lead) => <Lead key={lead.id} lead={lead} />)}</ul>
      ) : (
        <>
          <ol>{data.top.map((lead, i) => <Lead key={lead.id} lead={lead} place={i + 1} />)}</ol>
          {others.length > 0 && (
            <>
              <h3 className="mt-10 mb-1 text-xl font-bold tracking-tight">{data.top.length ? 'More leads' : 'Leads'}</h3>
              <ul>{others.map((lead) => <Lead key={lead.id} lead={lead} />)}</ul>
            </>
          )}
        </>
      )}
    </>
  );
}

const STATES = {
  lead: ['Lead', 'font-semibold text-primary'],
  waiting: ['Waiting for AI', 'text-foreground'],
  skipped: ['No match', 'text-muted-foreground'],
};

function Incoming({ data }) {
  const [more, setMore] = useState(false);
  if (!data.incoming.length) {
    return <p className="py-4 text-muted-foreground">Each new post shows up here the moment a scan reads it.</p>;
  }
  const posts = more ? data.incoming : data.incoming.slice(0, 20);
  return (
    <>
      <ul>
        {posts.map((post) => {
          const [label, style] = STATES[post.state];
          return (
            <li key={post.id} className="border-b py-3 last:border-0">
              <PostLink url={post.url} className="line-clamp-2 leading-snug font-medium">{post.title}</PostLink>
              <p className="mt-1 flex flex-wrap gap-x-4 text-sm text-muted-foreground">
                <span className={style}>{label}</span>
                <span>r/{post.sub}</span>
                <span>{ago(post.at)}</span>
              </p>
            </li>
          );
        })}
      </ul>
      {!more && data.incoming.length > 20 && (
        <Button variant="toggle" size="sm" className="-ml-3 mt-2 text-primary" onClick={() => setMore(true)}>
          Show the newest {data.incoming.length}
        </Button>
      )}
    </>
  );
}

function Dashboard(props) {
  const { data } = props;
  const [tab, setTab] = useState('leads');
  return (
    <main>
      <Band {...props} />
      <div className="mx-auto max-w-6xl px-5 py-8 sm:px-8 lg:py-12">
        {data.errors.length > 0 && (
          <section role="alert" className="mb-8 border-l-4 border-primary bg-secondary px-5 py-4">
            <h2 className="font-bold">Needs a fix</h2>
            {data.errors.map((error) => <p key={error} className="break-words">{error}</p>)}
          </section>
        )}
        <div className="mb-6 flex gap-1 lg:hidden" role="group" aria-label="Choose a view">
          <Button variant="toggle" aria-pressed={tab === 'leads'} onClick={() => setTab('leads')}>Leads</Button>
          <Button variant="toggle" aria-pressed={tab === 'incoming'} onClick={() => setTab('incoming')}>Incoming posts</Button>
        </div>
        <div className="grid gap-x-16 lg:grid-cols-[minmax(0,1.7fr)_minmax(0,1fr)]">
          <section className={tab === 'leads' ? '' : 'max-lg:hidden'}>
            <h2 className="mb-4 text-xl font-bold tracking-tight max-lg:sr-only">Best leads, last 24 hours</h2>
            <Leads data={data} />
          </section>
          <section className={tab === 'incoming' ? '' : 'max-lg:hidden'}>
            <h2 className="mb-1 text-xl font-bold tracking-tight max-lg:sr-only">Incoming posts</h2>
            <Incoming data={data} />
          </section>
        </div>
      </div>
    </main>
  );
}

/** Small view inside the Reddit feed. It must not scroll. */
function Preview({ data }) {
  return (
    <main className="flex h-dvh flex-col justify-between gap-5 overflow-hidden bg-band p-6 text-white">
      <div>
        <p className="font-bold">Lead Radar</p>
        <h1 className="mt-5 text-3xl leading-[1.08] font-bold tracking-tight text-balance">{headline(data)}</h1>
      </div>
      <Activity bars={data.bars} className="h-20" />
      <Button variant="band" onClick={(event) => requestExpandedMode(event.nativeEvent, 'default')}>Open dashboard</Button>
    </main>
  );
}

export default function App() {
  const state = useDashboard();
  if (!state.data) {
    if (state.offline) return <p className="p-6">The dashboard did not load. It tries again every 10 seconds.</p>;
    return (
      <main aria-busy="true">
        <Skeleton className="h-80 rounded-none" />
        <div className="mx-auto max-w-6xl space-y-4 p-8">
          <Skeleton className="h-8 w-2/3" />
          <Skeleton className="h-20" />
        </div>
      </main>
    );
  }
  return getWebViewMode() === 'inline' ? <Preview {...state} /> : <Dashboard {...state} />;
}
