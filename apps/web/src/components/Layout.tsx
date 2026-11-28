import { NavLink, Outlet } from 'react-router-dom';
import { useAuth } from '../lib/auth';

const link = ({ isActive }: { isActive: boolean }) =>
  `rounded-md px-2.5 py-1.5 text-sm font-medium whitespace-nowrap sm:px-3 ${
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
          <span className="mr-2 flex items-center gap-2 font-semibold sm:mr-4">
            <span className="inline-block h-3 w-3 rounded-full bg-rose-600" />
            <span className="hidden sm:inline">Recorder</span>
          </span>
          <NavLink to="/record" className={link}>
            Record
          </NavLink>
          <NavLink to="/videos" className={link}>
            My videos
          </NavLink>
          <span className="ml-auto hidden text-sm text-zinc-500 sm:inline">{user?.email}</span>
          <button
            className="btn btn-ghost ml-auto px-2 text-sm whitespace-nowrap sm:ml-0"
            onClick={() => void logout()}
          >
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
