// How to choose a password, for each way of installing Kaiju. The login screen and the start-up warning both use this.

export interface PasswordStep { when: string; command: string }

export const PASSWORD_STEPS: readonly PasswordStep[] = [
  { when: 'If Kaiju was installed on Proxmox: on the computer or container that runs Kaiju, open its console and run:', command: 'kaiju-set-password' },
  { when: 'If you installed Kaiju yourself, run this in the Kaiju folder:', command: 'npm run set-password' },
  { when: 'If you run Kaiju with Docker, run this in the Kaiju folder instead:', command: 'docker compose exec kaiju node server/cli.ts set-password' },
];

export const PASSWORD_ASK = 'Not sure which one applies? Ask whoever set up the planner.';

/** The same help for the terminal, one line per install, to print after "No password is set yet.". */
export const PASSWORD_HELP_TEXT: string =
  [...PASSWORD_STEPS.map((s) => `  ${s.when.replace(/:$/, '')} ${s.command}`), `  ${PASSWORD_ASK}`].join('\n');
