// SPDX-License-Identifier: AGPL-3.0-or-later
import type { Metadata, Viewport } from 'next';
import './globals.css';
import { I18nProvider } from '@/i18n/I18nProvider';
export const metadata: Metadata = {
  title: 'IndoLibre · Cuttack',
  description: 'An independent driving simulator for Cuttack, Odisha.',
};
export const viewport: Viewport = { width: 'device-width', initialScale: 1, viewportFit: 'cover' };

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en" className="dark">
      <body className="bg-lc-void text-lc-chalk antialiased">
        <I18nProvider>{children}</I18nProvider>
      </body>
    </html>
  );
}
