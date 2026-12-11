// The code to scan in "Open on your phone". The writer of the code (qr-encode.ts) is fetched only when this shows.
import { useEffect, useState } from 'react';
import type { ReactNode } from 'react';

/** Where the code writer comes from. Tests replace `load`. */
export const qrEncoder = { load: () => import('./qr-encode.ts') };

type Picture = ReturnType<Awaited<ReturnType<typeof qrEncoder.load>>['qrPicture']>;

/** `children` is the advice that goes with the code. `failed` takes the place of both when there is no code to show. */
export function PhoneQr({ address, failed, children }: { address: string; failed: ReactNode; children: ReactNode }) {
  const [picture, setPicture] = useState<Picture | 'failed' | null>(null);
  useEffect(() => {
    let live = true;
    // A file that cannot be fetched and a text too long for a code end the same way.
    qrEncoder.load().then((m) => m.qrPicture(address)).then((p) => { if (live) setPicture(p); }, () => { if (live) setPicture('failed'); });
    return () => { live = false; };
  }, [address]);
  if (picture === 'failed') return <>{failed}</>;
  return (
    <>
      {/* Always dark on white, in both looks, so a camera can read it. The empty box holds its place while it loads. */}
      <div className="h-[200px] w-[200px]">
        {picture && (
          <svg role="img" aria-label={picture.label} width={200} height={200} viewBox={`0 0 ${picture.side} ${picture.side}`} shapeRendering="crispEdges">
            <rect width={picture.side} height={picture.side} fill="#fff" />
            <path d={picture.path} fill="#000" />
          </svg>
        )}
      </div>
      {children}
    </>
  );
}
