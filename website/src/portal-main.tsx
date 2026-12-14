import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '@fontsource-variable/space-grotesk';
import '@fontsource-variable/inter';
import './styles/base.css';
import './styles/site.css';
import './styles/portal.css';
import { AccountPage, DownloadPage, PurchasePage, SuccessPage } from './portal/Pages';

const root = document.getElementById('root')!;
const Page = { account: AccountPage, purchase: PurchasePage, success: SuccessPage, download: DownloadPage }[
  root.dataset.page as 'account' | 'purchase' | 'success' | 'download'
];

createRoot(root).render(
  <StrictMode>
    {Page ? <Page /> : null}
  </StrictMode>,
);
