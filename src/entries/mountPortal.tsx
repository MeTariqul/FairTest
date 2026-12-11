import {createRoot} from 'react-dom/client';
import App from '../App.tsx';
import {ErrorBoundary} from '../components/common/ErrorBoundary.tsx';
import '../styles/index.css';
import {installWebpageExtensionBlocker} from '../security/extensionBlocker.ts';
import type {PageGroup} from '../utils/router.ts';

export function mountFairTestPage(pageGroup: PageGroup): void {
  (window as unknown as {__FAIRTEST_PAGE_GROUP__?: PageGroup}).__FAIRTEST_PAGE_GROUP__ =
    pageGroup;
  installWebpageExtensionBlocker();

  const rootEl = document.getElementById('root');
  if (!rootEl) return;

  createRoot(rootEl).render(
    <ErrorBoundary>
      <App />
    </ErrorBoundary>,
  );
}
