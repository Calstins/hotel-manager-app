import React from 'react';
import { createRoot } from 'react-dom/client';
import { HashRouter } from 'react-router-dom';
import './index.css';
import { App } from './App';
import { Providers } from './lib/providers';
import { UIProvider } from './lib/ui-state';

createRoot(document.getElementById('root')!).render(
  <React.StrictMode>
    <HashRouter>
      <Providers>
        <UIProvider>
          <App />
        </UIProvider>
      </Providers>
    </HashRouter>
  </React.StrictMode>,
);
