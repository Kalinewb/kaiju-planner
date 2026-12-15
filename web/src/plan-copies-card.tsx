// Settings: this device's own choice to keep the plans it opens, for "Read your plans without a connection".
import { useState } from 'react';
import { NO_ROOM, copyCount, lastRefusal, startKeeping, stopKeeping } from './plan-copies.ts';
import { KEEPING, stored } from './plan-keys.ts';
import { Button, Card } from './ui.tsx';

const plans = (n: number) => (n === 1 ? '1 plan' : `${n} plans`);
/** Why the last plan was not kept, and what to do next. */
const refusedWords = (why: string) => (why === NO_ROOM
  ? `${why}. Free some space on this device, then open the project again.`
  : `${why}. Make its longest texts shorter, then open the project again. Your other plans are still kept.`);

/** Shown only while the switch is on. Each device must press "Keep my plans on this device" itself. */
export function PlanCopiesCard() {
  const [, redraw] = useState(0);
  const [said, setSaid] = useState('');
  const keeping = stored(KEEPING);
  const count = copyCount();
  const refusal = lastRefusal();
  // Not a secure address (a browser says so for plain http): the app can't open without a connection from there.
  const secure = typeof window === 'undefined' || window.isSecureContext !== false;
  const keep = () => { const r = startKeeping(); setSaid(r.ok ? '' : `${r.message}. Free some space on this device, then press “Keep my plans on this device” again.`); redraw((n) => n + 1); };
  const stop = () => {
    const r = stopKeeping();
    setSaid(r.ok ? '' : 'This device would not let Kaiju remove them. Clear this site’s data in your browser’s settings.');
    redraw((n) => n + 1);
  };
  return (
    <Card>
      <h2 className="mb-2 font-semibold">Read your plans without a connection</h2>
      <div className="space-y-3 text-sm">
        <p>Each project you open is saved here as a page to read when your planner can't be reached. Anyone using this device can read it. The copies are removed when you log out, or the next time this device reaches your planner after being logged out, for example after the password was changed on another device. Copies older than 14 days are removed too.</p>
        {!secure && <p>Kaiju can open without a connection only from an https address. Open your planner at its https address to keep your plans on this device.</p>}
        {secure && !keeping && <Button variant="primary" className="min-h-11" onClick={keep}>Keep my plans on this device</Button>}
        {keeping && <p>This device keeps {plans(count)}.{count === 0 && ' Open a project to save it here.'}</p>}
        {(keeping || count > 0) && <Button className="min-h-11" onClick={stop}>Stop keeping them</Button>}
        {keeping && refusal && !said && <p role="alert" className="text-bad">{refusedWords(refusal)}</p>}
        <p role="status" className="text-bad empty:hidden">{said}</p>
        <p className="text-muted">On an iPhone or iPad, press this inside the installed app, because Safari and the app keep their own copies.</p>
      </div>
    </Card>
  );
}
