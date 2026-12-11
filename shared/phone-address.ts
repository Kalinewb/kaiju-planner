// Can a phone open the address this browser is using? Advice for "Open on your phone" in Settings, worked out
// from the planner's address alone. It decides nothing about who may log in: the server does that by the
// visitor's own address (server/auth.ts).

export type PhoneCase = 'https' | 'home-http' | 'this-computer' | 'other-http';

/** `protocol` and `hostname` as window.location gives them. */
export function phoneCase(protocol: string, hostname: string): PhoneCase {
  const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
  const ip = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host);
  const [a, b] = ip ? [Number(ip[1]), Number(ip[2])] : [-1, -1];
  // Checked before the protocol: https://localhost is still only this computer.
  if (a === 127 || host === 'localhost' || host.endsWith('.localhost') || host === '::1') return 'this-computer';
  if (protocol.startsWith('https')) return 'https';
  const first = host.includes(':') ? parseInt(host.split(':')[0] || '0', 16) : -1;
  const home = a === 10 || (a === 172 && b >= 16 && b <= 31) || (a === 192 && b === 168) || (a === 169 && b === 254)
    || (first >= 0xfc00 && first <= 0xfdff) || (first >= 0xfe80 && first <= 0xfebf)
    || /\.(local|lan|home\.arpa)$/.test(host);
  return home ? 'home-http' : 'other-http';
}

/**
 * Whether a code to scan is any use here. Not in the installed app, and not on a phone (narrow and touch-first):
 * nobody can scan their own screen. A wide touch screen may well be showing the code to a phone.
 */
export function showCode({ narrow, coarse, standalone }: { narrow: boolean; coarse: boolean; standalone: boolean }): boolean {
  return !standalone && !(narrow && coarse);
}
