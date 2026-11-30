import { createContext, useContext } from 'react';
import type { ReactNode } from 'react';
import { RouterProvider, createBrowserRouter } from 'react-router-dom';

const Page = createContext<ReactNode>(null);
function Everything() { return useContext(Page); }

let router: ReturnType<typeof createBrowserRouter> | undefined;

/**
 * The app's router. It is React Router's "data router" with one route that catches every address (the
 * app's own <Routes> do the rest), because only that kind can hold back a move while something is
 * unsaved (useBlocker in leave-guard.tsx), including the browser's Back button.
 */
export function BrowserRouter({ children }: { children: ReactNode }) {
  router ??= createBrowserRouter([{ path: '*', element: <Everything /> }]);
  return <Page.Provider value={children}><RouterProvider router={router} /></Page.Provider>;
}
