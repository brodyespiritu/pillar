import React from 'react';
import ReactDOM from 'react-dom/client';
import { BrowserRouter } from 'react-router-dom';
import { AuthProvider } from './context/AuthContext';
import App from './App';
import CrashScreen from './components/CrashScreen';
import Dialogs from './components/Dialogs';
import SaveFlash from './components/SaveFlash';
import { startAutoUpdate } from './lib/autoUpdate';
import './styles/global.css';
/* After global so its .modal.sheet rules land on top of the page stylesheets. */
import './styles/mobileForms.css';
import { watchKeyboard } from './lib/keyboard';

/* Pillar's code loaded and is running: index.html's can't-start message steps aside. */
window.__pillarStarted = true;

startAutoUpdate();

ReactDOM.createRoot(document.getElementById('root')).render(
  <React.StrictMode>
    <CrashScreen>
      <BrowserRouter>
        <AuthProvider>
          <App />
          <Dialogs />
          <SaveFlash />
        </AuthProvider>
      </BrowserRouter>
    </CrashScreen>
  </React.StrictMode>,
);

/* Publishes --kb so every bottom sheet can sit above the keyboard. */
watchKeyboard();
