import { Suspense, lazy } from 'react';
import type { ComponentType, ReactNode } from 'react';
import { LoadState } from './ui.tsx';

type PropsOf<C> = C extends ComponentType<infer P> ? P : never;

/**
 * A page whose code is fetched the first time it opens, so the first screen does not carry every page.
 * While the code loads it shows the usual "Loading…". If the code cannot be fetched (offline, or an old file
 * that a new version removed), the error reaches the crash screen with its Reload button, never a raw error.
 * `fallback` is for pieces that are not pages, such as the sidebar tree, which should stay quiet while loading.
 */
export function lazyPage<M, K extends keyof M>(load: () => Promise<M>, name: K, fallback: ReactNode = <LoadState error={null} />) {
  const Page = lazy(async () => ({ default: (await load())[name] as unknown as ComponentType<object> }));
  return function LazyPage(props: PropsOf<M[K]>) {
    return <Suspense fallback={fallback}><Page {...(props as object)} /></Suspense>;
  };
}
