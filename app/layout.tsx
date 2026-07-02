import './globals.css';
import type { Metadata } from 'next';

export const metadata: Metadata = {
  title: 'FIT Coaching Agent',
  description: 'Agentic coaching loop: compute → generate → validate → correct.',
};

export default function RootLayout({ children }: { children: React.ReactNode }) {
  return (
    <html lang="en">
      <body>{children}</body>
    </html>
  );
}
