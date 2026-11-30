import { useSyncExternalStore } from 'react';
import { install } from './install-guide.ts';
import type { InstallStep } from './install-guide.ts';
import { Button, Card } from './ui.tsx';

const RESULT: Partial<Record<InstallStep, string>> = {
  installed: 'Kaiju is installed. Look for its icon with your other apps.',
  declined: 'Kaiju was not installed. To try again, reload this page, or look for Install in your browser’s menu.',
  failed: 'Your browser could not start the install. Reload this page and try again, or look for Install in your browser’s menu.',
};

/** `secure` is false on a plain http address (except on the planner's own computer). */
export function InstallHelp({ step, secure, onInstall }: { step: InstallStep; secure: boolean; onInstall: () => void }) {
  const button = step === 'offered' || step === 'asking';
  return (
    <Card className="lg:col-span-2"><h2 className="mb-1 font-semibold">Install as an app</h2>
      <p className="mb-3 text-sm text-muted">Put Kaiju on your device with its own icon.</p>
      <div className="space-y-2 text-sm">
        {button && <Button variant="primary" className="min-h-11" disabled={step === 'asking'} onClick={onInstall}>Install</Button>}
        <p role="status" className={step === 'failed' ? 'text-bad' : undefined}>{RESULT[step]}</p>
        <p><strong>iPhone or iPad:</strong> Tap Share, then Add to Home Screen.</p>
        {!secure && <p className="rounded-lg bg-warn-soft px-3 py-2 text-warn">Installing needs an https address, so open your planner at its https address if it has one (an iPhone or iPad can add this page to the Home Screen without it).</p>}
        {secure && step === 'none' && <p className="text-muted">No Install button here? Kaiju may already be installed, or your browser’s menu may offer it.</p>}
      </div>
    </Card>
  );
}

export function InstallCard() {
  const step = useSyncExternalStore(install.subscribe, install.step, install.step);
  return <InstallHelp step={step} secure={window.isSecureContext} onInstall={() => { void install.ask(); }} />;
}
