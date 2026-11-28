import { StrictMode, Suspense, lazy } from 'react';
import { createRoot } from 'react-dom/client';
import { BrowserRouter, Navigate, Route, Routes } from 'react-router-dom';
import Layout from './components/Layout';
import { AuthProvider, RequireOwner } from './lib/auth';
import Login from './pages/Login';
import './index.css';

const Videos = lazy(() => import('./pages/Videos'));
const Record = lazy(() => import('./pages/Record'));
const Watch = lazy(() => import('./pages/Watch'));
const Showcase = lazy(() => import('./pages/Showcase'));

const fallback = <div className="p-8 text-zinc-500">Loading…</div>;

function App() {
  return (
    <BrowserRouter>
      <AuthProvider>
        <Suspense fallback={fallback}>
          <Routes>
            <Route path="/" element={<Showcase />} />
            <Route path="/login" element={<Login />} />
            <Route path="/v/:slug" element={<Watch />} />
            <Route
              element={
                <RequireOwner>
                  <Layout />
                </RequireOwner>
              }
            >
              <Route path="/videos" element={<Videos />} />
              <Route path="/record" element={<Record />} />
            </Route>
            <Route path="*" element={<Navigate to="/" replace />} />
          </Routes>
        </Suspense>
      </AuthProvider>
    </BrowserRouter>
  );
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
