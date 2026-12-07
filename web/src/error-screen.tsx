import { Component } from 'react';
import type { ReactNode } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { CRASHED, WORKING, clearsCrash } from './crash.ts';
import type { CrashState } from './crash.ts';
import { CRASH_TITLE } from './page-title.ts';
import { Button, Logo, useTabTitle } from './ui.tsx';

function CrashScreen() {
  useTabTitle(CRASH_TITLE);
  return (
    <main className="flex min-h-full items-center justify-center p-4">
      <div className="w-full max-w-sm space-y-4 rounded-2xl border border-line bg-panel p-6 shadow-sm">
        <div className="flex items-center gap-3"><Logo /><div className="text-lg font-semibold">Kaiju Planner</div></div>
        <div role="alert" className="space-y-2">
          <h1 className="text-xl font-semibold tracking-tight">This page stopped working</h1>
          <p className="text-muted">Something went wrong while showing it. What you had already saved is still there.</p>
          <p>Reload the page to try again. If you were typing something that was not saved, you may need to type it again.</p>
        </div>
        <Button type="button" variant="primary" className="min-h-11 w-full" autoFocus onClick={() => location.reload()}>Reload page</Button>
        {/* An installed app has no Back button, so there has to be a way to another page from here. */}
        <Link to="/" className="flex min-h-11 items-center justify-center text-center text-accent underline">Still not working? Go to Overview</Link>
      </div>
    </main>
  );
}

/**
 * React only offers error boundaries as classes. `visit` is different for every move between pages.
 * `fallback` replaces the crash screen, for a small extra part that may simply be left out (`null` shows nothing).
 */
export class CrashCatcher extends Component<{ visit: string; children: ReactNode; fallback?: ReactNode }, CrashState> {
  state: CrashState = WORKING;
  static getDerivedStateFromError(): CrashState { return CRASHED; }
  componentDidUpdate(previous: { visit: string }, before: CrashState) {
    if (clearsCrash(before, previous.visit, this.props.visit)) this.setState(WORKING);
  }
  render() {
    if (!this.state.crashed) return this.props.children;
    return this.props.fallback === undefined ? <CrashScreen /> : this.props.fallback;
  }
}

/** Goes around the whole app, inside the router: a crash shows a plain screen instead of a blank one. */
export function ErrorBoundary({ children }: { children: ReactNode }) {
  return <CrashCatcher visit={useLocation().key}>{children}</CrashCatcher>;
}
