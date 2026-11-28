import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';

const link = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-3 py-1.5 text-sm font-medium ${
    isActive
      ? 'bg-zinc-900 text-white dark:bg-white dark:text-zinc-900'
      : 'text-zinc-600 hover:bg-zinc-100 dark:text-zinc-300 dark:hover:bg-zinc-800'
  }`;

export default function Layout() {
  const { user, logout } = useAuth();
  return (
    <div className="min-h-screen">
      <header className="sticky top-0 z-20 border-b border-zinc-200 bg-white/90 backdrop-blur dark:border-zinc-800 dark:bg-zinc-950/90">
        <div className="mx-auto flex max-w-6xl items-center gap-2 px-4 py-2">
          <span className="mr-4 flex items-center gap-2 font-semibold">
            <span className="inline-block h-3 w-3 rounded-full bg-rose-600" /> Recorder
          </span>
          <NavLink to="/record" className={link}>
            Record
          </NavLink>
          <NavLink to="/videos" className={link}>
            My videos
          </NavLink>
          <span className="ml-auto hidden text-sm text-zinc-500 sm:inline">{user?.email}</span>
          <button className="btn btn-ghost text-sm" onClick={() => void logout()}>
            Sign out
          </button>
        </div>
      </header>
      <main className="mx-auto max-w-6xl px-4 py-6">
        <Outlet />
      </main>
    </div>
  );
}
