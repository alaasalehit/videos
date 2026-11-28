import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, formatDuration } from '../lib/api';
import { useAuth } from '../lib/auth';

interface Item {
  slug: string;
  title: string;
  description: string;
  durationMs: number | null;
  posterUrl: string;
}

/** Optional public page listing public videos (SHOWCASE_ENABLED=true). */
export default function Showcase() {
  const { user } = useAuth();
  const [items, setItems] = useState<Item[] | null>(null);
  const [disabled, setDisabled] = useState(false);

  useEffect(() => {
    api<{ items: Item[] }>('/api/showcase')
      .then((r) => setItems(r.items))
      .catch(() => setDisabled(true));
  }, []);

  return (
    <div className="mx-auto max-w-5xl px-4 py-10">
      <header className="mb-8 flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Videos</h1>
        <Link to={user ? '/videos' : '/login'} className="btn btn-secondary">
          {user ? 'My videos' : 'Sign in'}
        </Link>
      </header>
      {disabled && <p className="text-zinc-500">Nothing to see here.</p>}
      {items && items.length === 0 && <p className="text-zinc-500">No public videos yet.</p>}
      <div className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        {items?.map((v) => (
          <Link key={v.slug} to={`/v/${v.slug}`} className="card overflow-hidden hover:shadow-md">
            <img
              src={v.posterUrl}
              alt=""
              className="aspect-video w-full bg-zinc-200 object-cover dark:bg-zinc-800"
            />
            <div className="p-3">
              <p className="font-medium">{v.title}</p>
              <p className="text-sm text-zinc-500">{formatDuration(v.durationMs)}</p>
            </div>
          </Link>
        ))}
      </div>
    </div>
  );
}
