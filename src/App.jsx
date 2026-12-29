import { lazy, Suspense } from 'react';

// Pisahkan bundel admin dan mobile agar halaman scan mobile tidak perlu
// mengunduh dashboard admin, komponen bukti/fraud, maupun library XLSX.
const MobileApp = lazy(() => import('./mobile/MobileApp.jsx'));
const AdminApp = lazy(() => import('./admin/AdminApp.jsx'));

function AppLoading() {
  return <div style={{ padding: 32 }}>Memuat aplikasi...</div>;
}

export default function App() {
  const isAdmin = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');
  return (
    <Suspense fallback={<AppLoading />}>
      {isAdmin ? <AdminApp /> : <MobileApp />}
    </Suspense>
  );
}
