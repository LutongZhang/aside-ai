import React from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App';
import { SystemAssistant, SystemBubble } from './SystemAssistant';
import { SystemDirectory } from './SystemDirectory';
import { ScreenshotEditor } from './ScreenshotEditor';
import './styles.css';

const surface = new URLSearchParams(window.location.search).get('surface');
createRoot(document.getElementById('root')!).render(surface === 'screenshot' ? <ScreenshotEditor /> : surface === 'assistant' ? <SystemAssistant /> : surface === 'bubble' ? <SystemBubble /> : surface === 'directory' ? <SystemDirectory /> : <App />);
