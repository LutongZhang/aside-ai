/// <reference types="vite/client" />
import type { DesktopAPI } from '../shared/models';
declare global { interface Window { aside?: DesktopAPI } }
export {};
