import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AuthProvider, useAuth } from '@/contexts/AuthContext';
import { ThemeProvider } from '@/contexts/ThemeContext';
import App from './App';
import { UpdateBar } from '@/components/UpdateBar';
import { AaaFuelPortal } from '@/pages/AaaFuelPortal';
import './index.css';
import './styles/ui-v2.css';
import { installTableSort } from '@/lib/tableSort';
import { installMovedBanner } from '@/lib/movedBanner';
import { ClassicOnly } from '@/lib/uiV2';
import { reviewLink, StandaloneReview } from '@/components/BatchReviewPanel';

installTableSort();
installMovedBanner();

/** The AAA Fuel sister company only ever gets its own portal, never the main app. */
function Root() {
  const { user, isAaaFuel, loading } = useAuth();
  if (!loading && user && isAaaFuel) {
    return (
      <ClassicOnly.Provider value>
        <AaaFuelPortal />
      </ClassicOnly.Provider>
    );
  }
  if (!loading && user && reviewLink) return <StandaloneReview link={reviewLink} />;
  return <App />;
}

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ThemeProvider>
      <AuthProvider>
        <Root />
        <UpdateBar />
      </AuthProvider>
    </ThemeProvider>
  </StrictMode>
);
