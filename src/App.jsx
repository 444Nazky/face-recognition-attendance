import MobileApp from './mobile/MobileApp.jsx';
import AdminApp from './admin/AdminApp.jsx';

export default function App() {
  const isAdmin = typeof window !== 'undefined' && window.location.pathname.startsWith('/admin');
  return isAdmin ? <AdminApp /> : <MobileApp />;
}
