/** For an error nobody foresaw while starting; the details line follows it. */
export const UNEXPECTED = 'Kaiju did not start because something unexpected went wrong. Start Kaiju again; if it happens again, give the line below to whoever helps you.';

/** The port to listen on from PORT: 3210 when it is unset or blank, null when it is not a port number. */
export function portFrom(value: string | undefined): number | null {
  if (!value?.trim()) return 3210;
  const port = Number(value);
  return Number.isInteger(port) && port >= 0 && port <= 65535 ? port : null;
}

/** Why the server cannot listen, and what to do next. */
export function listenProblem(code: string | undefined, host: string, port: number): string {
  if (code === 'EADDRINUSE')
    return `Kaiju did not start: port ${port} is already in use. Kaiju may already be running; close the other one or set PORT to another number.`;
  if (code === 'EACCES')
    return `Kaiju did not start: this computer does not let it use port ${port}. Set PORT to another number, such as 3210.`;
  if (code === 'ERR_SOCKET_BAD_PORT')
    return 'Kaiju did not start: PORT is not a port number. Set PORT to a number from 1 to 65535, or remove it.';
  if (code === 'EADDRNOTAVAIL' || code === 'ENOTFOUND' || code === 'EAI_AGAIN')
    return `Kaiju did not start: HOST is set to "${host}", which is not an address of this computer. Remove HOST, then start Kaiju again.`;
  return UNEXPECTED;
}
