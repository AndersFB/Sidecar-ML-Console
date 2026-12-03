import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import App from './App';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ConnectionProvider } from './state/ConnectionContext';
import './index.css';

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <ErrorBoundary>
      <ConnectionProvider>
        <App />
      </ConnectionProvider>
    </ErrorBoundary>
  </StrictMode>,
);
