import React from 'react';
import {createRoot} from 'react-dom/client';
import {I18nProvider} from '../hooks/useI18n';
import {SessionSidebar} from '../components/SessionSidebar';
createRoot(document.getElementById('app')!).render(<I18nProvider><SessionSidebar executionEngine="pi" selectedSessionId={null} onSelectSession={() => {}} /></I18nProvider>);
