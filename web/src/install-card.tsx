import type { ReactNode } from 'react';
import { createContext, useContext, useSyncExternalStore } from 'react';
import { phoneCase, showCode } from '../../shared/phone-address.ts';
import { CopyButton } from './copy-button.tsx';
import { install } from './install-guide.ts';
import type { InstallStep } from './install-guide.ts';
import { PHONE_QUERY } from './phone-menu.ts';
import { PhoneQr } from './phone-qr.tsx';
import { Button, Card } from './ui.tsx';

const RESULT: Partial<Record<InstallStep, string>> = {
  installed: 'Kaiju is installed. Look for its icon with your other apps.',
  declined: 'Kaiju was not installed. To try again, reload this page, or look for Install in your browser’s menu.',
  failed: 'Your browser could not start the install. Reload this page and try again, or look for Install in your browser’s menu.',
};

/** The address this browser is using, and what kind of device it is. */
export interface Phone { protocol: string; hostname: string; address: string; narrow: boolean; coarse: boolean; standalone: boolean }

const README = 'https://github.com/Kalinewb/kaiju-planner';

function ReadmeLink({ anchor, children }: { anchor: string; children: string }) {
  return <p><a className="inline-flex min-h-11 items-center text-accent underline" href={`${README}#${anchor}`} target="_blank" rel="noopener noreferrer">{children}</a></p>;
}

/** The set-up details, closed until asked for, so the help is one sentence and one next step. */
function SetUp({ children }: { children: ReactNode }) {
  return (
    <details className="rounded-lg border border-line px-3">
      <summary className="cursor-pointer py-3 font-medium">How to set this up</summary>
      <div className="space-y-2 pb-3">{children}</div>
    </details>
  );
}

function Address({ address }: { address: string }) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-all font-mono">{address}</span>
      <CopyButton className="min-h-11" load={() => address}>Copy address</CopyButton>
    </div>
  );
}

/** How to get from this device to a phone. Everything comes from the address: nothing is asked of the planner. */
function OnYourPhone({ phone }: { phone: Phone }) {
  const kind = phoneCase(phone.protocol, phone.hostname);
  const address = <Address address={phone.address} />;
  let body;
  // First, because an address that only works on this computer is no use to copy to another device either.
  if (kind === 'this-computer') {
    body = <>
      <p>Your phone cannot open this address, because it only works on this computer.</p>
      <p>To use Kaiju on your phone, open your planner at an address your phone can reach.</p>
      <SetUp>
        <p>Started with Docker? Set up an HTTPS proxy on this computer, then open the https address on your phone.</p>
        <ReadmeLink anchor="an-https-proxy-with-docker">How to set up an HTTPS proxy with Docker</ReadmeLink>
        <p>Started with npm run local? Run Kaiju as a home server instead.</p>
        <ReadmeLink anchor="install-on-proxmox">How to install on Proxmox</ReadmeLink>
      </SetUp>
    </>;
  } else if (!showCode(phone)) {
    body = <>{address}<p>This is your planner’s address. Copy it to open Kaiju on another device.</p></>;
  } else if (kind === 'other-http') {
    body = <><p>Your phone cannot install Kaiju from this address, because it is not https.</p><p>Open your planner’s https address on your phone.</p></>;
  } else {
    const failed = <>{address}<p>The code could not be shown. Type this address on your phone, or reload this page.</p></>;
    body = (
      <PhoneQr address={phone.address} failed={failed}>
        {address}
        {kind === 'https' ? <p>Point your phone’s camera at the code, log in, then install it as above.</p> : <>
          <p>Your phone can open this address only on the same Wi-Fi, and cannot install Kaiju from it, because it is not https.</p>
          <p>To install Kaiju on your phone, open your planner at an https address.</p>
          <SetUp>
            <p>An https address needs an HTTPS proxy in front of your planner.</p>
            <ReadmeLink anchor="using-it-on-the-internet-https--nginx">Using it on the internet</ReadmeLink>
          </SetUp>
        </>}
      </PhoneQr>
    );
  }
  return <div className="mt-4 space-y-2 border-t border-line pt-3 text-sm"><h3 className="font-semibold">On your phone</h3>{body}</div>;
}

/** `secure` is false on a plain http address (except on the planner's own computer). */
export function InstallHelp({ step, secure, onInstall, phone }: { step: InstallStep; secure: boolean; onInstall: () => void; phone?: Phone }) {
  const button = step === 'offered' || step === 'asking';
  return (
    <Card className="lg:col-span-2"><h2 className="mb-1 font-semibold">Install as an app</h2>
      <p className="mb-3 text-sm text-muted">Put Kaiju on your device with its own icon.</p>
      <div className="space-y-2 text-sm">
        {button && <Button variant="primary" className="min-h-11 pointer-fine:min-h-0 w-fit self-start" disabled={step === 'asking'} onClick={onInstall}>Install</Button>}
        <p role="status" className={step === 'failed' ? 'text-bad' : undefined}>{RESULT[step]}</p>
        <p><strong>iPhone or iPad:</strong> Tap Share, then Add to Home Screen.</p>
        {!secure && <p className="rounded-lg bg-warn-soft px-3 py-2 text-warn">Installing needs an https address, so open your planner at its https address if it has one (an iPhone or iPad can add this page to the Home Screen without it).</p>}
        {secure && step === 'none' && <p className="text-muted">No Install button here? Kaiju may already be installed, or your browser’s menu may offer it.</p>}
      </div>
      {phone && <OnYourPhone phone={phone} />}
    </Card>
  );
}

/** Whether Settings → Experimental → 'Open on your phone' is on. The settings page, which has read it, says so. */
export const PhoneLinkOn = createContext(false);

/** Whether a media query matches, kept up to date when the screen turns or the window is resized. */
function useMedia(query: string): boolean {
  const media = () => (typeof window.matchMedia === 'function' ? window.matchMedia(query) : null);
  return useSyncExternalStore(
    (changed) => { const m = media(); m?.addEventListener('change', changed); return () => m?.removeEventListener('change', changed); },
    () => media()?.matches ?? false,
    () => false,
  );
}

export function InstallCard() {
  const step = useSyncExternalStore(install.subscribe, install.step, install.step);
  const narrow = useMedia(PHONE_QUERY), coarse = useMedia('(pointer: coarse)'), standalone = useMedia('(display-mode: standalone)');
  const phone = useContext(PhoneLinkOn)
    ? { protocol: window.location.protocol, hostname: window.location.hostname, address: `${window.location.origin}/`, narrow, coarse, standalone }
    : undefined;
  return <InstallHelp step={step} secure={window.isSecureContext} phone={phone} onInstall={() => { void install.ask(); }} />;
}
