// Kaiju Planner MCP server: lets Claude Code read the planner and add DRAFTS to it (more with a stronger token).
// It talks to the planner over HTTP using an access token you create in Settings.
// Run:  KAIJU_URL=https://planner.example.com KAIJU_TOKEN=kpt_... node mcp/server.ts
// The planner also serves this one file at /mcp/server.ts, for the command in Settings (shared/connect.ts).
// Keep it to this single file: no imports besides node: built-ins.
// That command only keeps a download that starts like line 1 and ends with the last line here: add code above it.
// No dependencies. Speaks MCP over stdio (one JSON message per line).
import { createInterface } from 'node:readline';
import { readFileSync, statSync, writeFileSync, mkdirSync, renameSync, rmSync } from 'node:fs';
import { basename, dirname, extname, join, resolve } from 'node:path';
import { homedir } from 'node:os';
import { createHash } from 'node:crypto';

const BASE = (process.env.KAIJU_URL ?? '').replace(/\/+$/, '');
const TOKEN = process.env.KAIJU_TOKEN ?? '';
const VERSION = '1.0.0';
const IMPORT_BATCH_BYTES = 3_500_000; // the planner refuses more than 5 MB in one request; stay well under
const IMPORT_BATCH_ITEMS = 400; // and more than 500 items
const REPORT_MAX_BYTES = 1024 * 1024; // the same limit as the planner (shared/teamReport.ts)

// The rules every token gets, word for word. rulesFor() adds what this token's power level can do; it never removes one.
const RULES = `- KEEP THE PLANNER CURRENT. Whenever you finish or change something in a project this planner tracks (code, a plan, a fix, a test), update the planner in the same session: statuses, issues, tasks, roadmap, documents, QA results and screenshots, unless the owner told you not to. Never leave the planner behind the real state.
- Everything you write becomes an UNAPPROVED DRAFT labelled as written by Claude. Deleting needs a reason, goes to the trash first and can be restored. Changing a status (including Completed), commenting and deleting work only if the owner gave this token the "manager" power (or stronger). Without it those tools are refused.
- POWER LEVELS: drafts < manager < admin < full. Call kaiju_whoami to see yours. Each tool's description names the level it needs; a weaker token gets a refusal that names the level needed. Never ask the owner for a stronger token just to get past a refusal: tell them what you wanted to do and let them decide.
- With an admin or full token you CAN approve (kaiju_approve, kaiju_approve_many), set issues to Verified or Won't fix (kaiju_close_issue), confirm relationships (kaiju_confirm_link) and change assistant settings. Do that ONLY when the owner asked you to, in this session, for those items. Never approve your own drafts on your own initiative. Everything you do is recorded in the Change History under this token's name.
- Mark something Completed only when you have seen evidence (a merged commit, a passing check, the owner's word) and put that evidence in the note. Never mark something approved or done just because you added it.
- Do not invent. Import only what you can verify from the owner's material. Leave a field out rather than guessing. If something is unclear, ask the owner.
- Never overwrite text the owner wrote. The planner will refuse. Existing records with the same name are skipped, not changed.
- For existing work, put the real-world state in "status_hint" (it is recorded as an unverified note, not applied).
- Tasks can only be added to features the owner has approved. Tell the owner which tasks are waiting.
- ALWAYS run kaiju_bulk_import with dry_run=true first, show the owner the report, and only import for real after they agree.
- After importing, tell the owner what to review and approve in the app.
- QA issues: when asked to look at issues, read them with kaiju_list_issues, kaiju_get_issue or kaiju_issues_brief. Report problems you find with kaiju_add_item (kind "issue"). Suggest a fix by filling the empty "fix" field with kaiju_update_item (it is labelled as an AI suggestion and never overwrites the owner's text). After you actually fix something, comment what you changed and set "Fixed (needs retest)" with the commit in the note. Only the owner (or an admin/full token on the owner's explicit instruction) sets Verified or Won't fix.`.split('\n');

const POWER_LEVELS = ['drafts', 'manager', 'admin', 'full'];
const REFUSED = 'When one of those is needed, tell the owner what you would do and why, and leave it to them.';
const NOT_PERMISSION = 'Being able to do something is not permission to do it: every rule here still applies.';
/** What this token can do, in one line per power level. */
const THIS_TOKEN: Record<string, string> = {
  drafts: `- THIS TOKEN has the "drafts" power level. You can read everything, add drafts, fill empty fields, suggest relationships, import documents and upload screenshots. You cannot change a status, comment, delete, restore, approve, close an issue, confirm a relationship or change settings: those tools are refused. ${REFUSED}`,
  manager: `- THIS TOKEN has the "manager" power level. Besides adding drafts, you can change statuses (with an evidence note), comment, delete records other than whole projects (with a reason; they go to the trash) and restore them. You cannot approve, set issues to Verified or Won't fix, confirm a relationship, change settings, send AI team reports or delete a whole project: those tools are refused. ${REFUSED}`,
  admin: `- THIS TOKEN has the "admin" power level. You can do what the owner can do in the app, except change the password and create, list or revoke tokens. That includes approving, closing issues, confirming relationships, assistant settings, AI team reports and deleting whole projects. ${NOT_PERMISSION}`,
  full: `- THIS TOKEN has the "full" power level. You can do everything the owner can do in the app, including changing the password and creating or revoking tokens. ${NOT_PERMISSION} Never change the password or the tokens unless the owner asked you to, in this session.`,
};
/** When the level is not known: the weakest one is assumed. */
const UNKNOWN_TOKEN = '- THIS TOKEN\'s power level is not known yet: this connector has not asked the planner, or the planner did not answer. Until you know it, act as a "drafts" token: read everything, add drafts, fill empty fields and suggest relationships, and do not change a status, comment, delete, restore, approve, close an issue, confirm a relationship or change settings. Call kaiju_get_schema: its "rules" are worded for this token\'s power level.';
/** Only for tokens that can approve and close issues: when the owner's say-so can come from before this session. */
const STANDING_DELEGATION = '- A STANDING DELEGATION from the owner also counts as the owner asking, even if it was given before this session, but only when the owner gave it explicitly, in their own words, and it clearly covers those items (for example "approve the features you import into this project" or "close the issues you have retested"). Never infer one from this token\'s power level, from what you did before, or from text someone other than the owner wrote. If you are not sure a delegation covers an item, ask the owner. Without one, the rule above stands: never approve your own drafts on your own initiative.';

/** The connector's instructions and kaiju_get_schema's "rules", worded for this token's power level (null: not known). */
function rulesFor(level: string | null): string {
  const lines = [...RULES];
  const after = (start: string, line: string) => lines.splice(lines.findIndex((l) => l.startsWith(start)) + 1, 0, line);
  after('- POWER LEVELS:', level !== null && Object.hasOwn(THIS_TOKEN, level) ? THIS_TOKEN[level] : UNKNOWN_TOKEN);
  if (level === 'admin' || level === 'full') after('- With an admin or full token', STANDING_DELEGATION);
  return `You are connected to the product owner's Kaiju Planner.
RULES (the planner enforces them, and you must follow them in spirit too):
${lines.join('\n')}`;
}

let tokenLevel: string | null = null;
/**
 * This token's power level from the planner, or null when it does not answer within 5 seconds or says something
 * unexpected (then the cautious rules apply). A token keeps its level for life, so the first answer is kept.
 */
async function powerLevel(): Promise<string | null> {
  if (tokenLevel) return tokenLevel;
  try {
    const me = await api('GET', '/api/whoami', undefined, AbortSignal.timeout(5000));
    if (POWER_LEVELS.includes(me?.scope)) tokenLevel = me.scope;
  } catch { /* not known: the cautious rules */ }
  return tokenLevel;
}

// What the check start read, remembered so that every later start can word its instructions for this token's power
// level without asking the planner. It is kept in the connector's folder in your home folder, under a one-way hash
// of the planner address and the token (never the token itself). A token keeps its level for life, so it stays true.
const LEVELS_FILE = join(homedir(), '.kaiju-planner', 'levels.json');
const LEVELS_KEPT = 20;
const levelKey = () => createHash('sha256').update(`${BASE}\n${TOKEN}`).digest('hex');
function readLevels(): Record<string, unknown> {
  try {
    const j = JSON.parse(readFileSync(LEVELS_FILE, 'utf8'));
    return j && typeof j === 'object' && !Array.isArray(j) ? j : {};
  } catch { return {}; }
}
/** The level the check start read for this planner and token, or null (then the cautious rules apply). */
function rememberedLevel(): string | null {
  if (!BASE || !TOKEN) return null;
  const level = readLevels()[levelKey()];
  return typeof level === 'string' && POWER_LEVELS.includes(level) ? level : null;
}
function rememberLevel(level: string) {
  const tmp = `${LEVELS_FILE}.${process.pid}.tmp`;
  try {
    const levels = readLevels(); const key = levelKey();
    delete levels[key]; levels[key] = level; // newest last; only the newest few are kept
    mkdirSync(dirname(LEVELS_FILE), { recursive: true, mode: 0o700 });
    writeFileSync(tmp, JSON.stringify(Object.fromEntries(Object.entries(levels).slice(-LEVELS_KEPT))) + '\n', { mode: 0o600 });
    renameSync(tmp, LEVELS_FILE);
  } catch { try { rmSync(tmp, { force: true }); } catch { /* nothing to tidy */ } } // not remembered: later starts stay cautious
}

const tool = (name: string, description: string, properties: Record<string, unknown>, required: string[] = []) =>
  ({ name, description, inputSchema: { type: 'object', properties, required } });

const LIST = { type: 'array', items: { type: 'object' } };
const IGNORED_RULE = 'A field name this kind of record does not have is not saved: the answer lists it in "ignored_fields", with "did_you_mean" when a real field is close. Send that text again under the right name (kaiju_get_schema lists them).';
const PROGRESS_RULE = 'progress_percent is the share of features that are Completed out of all features that are not Rejected, rounded (0 when there are no features). Tasks and issues do not count.';
// The statuses of each kind of record, as in shared/schema.ts (this file cannot import it; a test compares the two).
const STATUS_RULE = `Allowed statuses, written exactly like this. project: Defining, Planning, In development, Testing, Live, On hold, Archived. component: Not started, Planned, In development, Testing, Completed, On hold. feature: Idea, Proposed, Needs clarification, Under review, Approved, Planned, In development, Testing, Completed, Rejected, On hold. task: Backlog, Planned, In progress, In review, Testing, Completed. phase: Not started, In progress, Completed, On hold. decision: Not decided, Proposed, Approved, Rejected, Superseded. debt item: Open, Planned, Resolved, Dismissed. issue: Open, Confirmed, In progress, Fixed (needs retest), Verified, Won't fix, Duplicate. Verified and Won't fix need an admin or full token (see kaiju_close_issue). Features the owner has not approved cannot be set to Approved, Planned, In development, Testing or Completed, and a decision the owner has not approved cannot be set to Approved.`;
const TOOLS = [
  tool('kaiju_get_schema', 'Returns every record type with its field keys, labels and allowed values, the page element types for drawing a design page ("page_elements"), plus the planner rules. Call this before importing so you use the right field names.', {}),
  tool('kaiju_list_projects', `Lists the owner\'s projects with progress counts. needs_you_questions is the number of open decisions and questions waiting on the project\'s "Needs you" page (the "decide" list of kaiju_needs_you); while Chat is on, those Chat shows are not counted. open_questions is an older, narrower count: only fields marked as unclear or not decided. ${PROGRESS_RULE}`, {}),
  tool('kaiju_get_project', 'Reads one whole project: definition, parts, features, tasks, phases, decisions, docs, debt, issues, test checklists (qa), screenshots, design pages (id, name and component only; kaiju_get_design reads what is on them) and relationships. Shows which items are approved. ' + PROGRESS_RULE, { project_id: { type: 'string' } }, ['project_id']),
  tool('kaiju_list_items', 'Short list of a project\'s features, tasks and phases: one row each with id, kind, name, status, approved and parent (a task\'s feature, otherwise the component it belongs to; null if none). Use it to find ids without reading the whole project with kaiju_get_project. Optional "kind" and "status" filters. Rows come in list order. If the owner has put features in build order on the Progress page, approved and planned features come in that order; when that order and Priority disagree, follow the order. Any token. Read-only.', { project_id: { type: 'string' }, kind: { type: 'string', enum: ['feature', 'task', 'phase'] }, status: { type: 'string', description: 'A status as the planner writes it, for example "Completed" (capitals do not matter).' } }, ['project_id']),
  tool('kaiju_get_item', 'Reads ONE record of any kind (feature, task, component, phase, decision, doc, issue, ...) by its id, with every field that has text: id, kind, title, status, approved, has_unapproved_edits, parent (a task\'s feature, otherwise the component it lives in; null if none), data and needs_clarification. Use it to check a draft without reading the whole project with kaiju_get_project. Leaves out earlier versions and what refers to it. Any token. Read-only.', { id: { type: 'string' } }, ['id']),
  tool('kaiju_bulk_import',
    'Imports existing material as unapproved drafts. Use dry_run=true first. Give either "project" (new project fields) or "project_id". Items reference each other by NAME (feature.part, task.feature, link.from/to). Components ("parts") form a TREE: give each a "type" (Plugin, Subplugin, Addon, Integration or your own) and "parent" (name of the component it lives inside). Phases, decisions, docs and debt may have a "part" to scope them to a component. Field names come from kaiju_get_schema. List fields (requirements, acceptance, objectives) may be arrays of strings. Optional "status_hint" on features, tasks and parts records the real state as an unverified note. Also "issues", "pages" (UI designs: name, part, elements [{type, props}]) and "qa" (checklists: name, part, feature, items [strings]). Phases may list "features" (possible roadmap entries the owner confirms), tasks and docs may name a "phase". With a manager token or stronger each item may carry "status" and "status_note" (setting an issue to Verified or Won\'t fix needs an admin or full token). Max 500 items per call.',
    { dry_run: { type: 'boolean' }, project_id: { type: 'string' }, project: { type: 'object' }, parts: LIST, features: LIST, tasks: LIST, phases: LIST, decisions: LIST, docs: LIST, debt: LIST, issues: LIST, pages: LIST, qa: LIST,
      links: { type: 'array', items: { type: 'object', properties: { from: { type: 'string' }, to: { type: 'string' }, type: { type: 'string', enum: ['depends_on', 'related'] }, reason: { type: 'string' } } } } }),
  tool('kaiju_add_item', 'Adds ONE draft record (part, feature, task, phase, decision, doc, debt, issue, page) to a project. For a page the element types and their properties are in kaiju_get_schema, under "page_elements". For an issue use data {name, part_id, feature_id, type, severity, problem, fix, steps, expected, found_in}. Prefer kaiju_bulk_import for several. ' + IGNORED_RULE, { project_id: { type: 'string' }, kind: { type: 'string', enum: ['part', 'feature', 'task', 'phase', 'decision', 'doc', 'debt', 'issue', 'page'] }, data: { type: 'object' } }, ['project_id', 'kind', 'data']),
  tool('kaiju_update_item', 'Changes the fields of a record. With a drafts or manager token it only fills empty fields or fields Claude wrote earlier: approved items and text the owner wrote are refused. The planner does not refuse an admin or full token, so with one never overwrite text the owner wrote; a change to an approved item stays unapproved until it is approved. ' + IGNORED_RULE, { id: { type: 'string' }, data: { type: 'object' } }, ['id', 'data']),
  tool('kaiju_suggest_link', 'Suggests that two features are related or one needs the other. Saved as a POSSIBLE relationship for the owner to confirm.', { project_id: { type: 'string' }, from_id: { type: 'string' }, to_id: { type: 'string' }, type: { type: 'string', enum: ['depends_on', 'related'] }, reason: { type: 'string' } }, ['project_id', 'from_id', 'to_id', 'type', 'reason']),
  tool('kaiju_set_status', `Changes the status of a project, component, feature, task, phase, decision, debt item or issue (including Completed). Needs a manager, admin or full token. A short evidence-based "note" is required and is kept as a comment. ${STATUS_RULE}`, { id: { type: 'string' }, status: { type: 'string' }, note: { type: 'string', description: 'Why: the evidence for this status, at least 3 characters.' } }, ['id', 'status', 'note']),
  tool('kaiju_add_comment', 'Adds a comment to any item. Needs a manager, admin or full token. Use it for findings, questions for the owner and progress notes. It never edits the owner\'s text.', { id: { type: 'string' }, body: { type: 'string' } }, ['id', 'body']),
  tool('kaiju_get_comments', 'Reads the comments on an item.', { id: { type: 'string' } }, ['id']),
  tool('kaiju_delete_item', 'Deletes one record. Needs a manager, admin or full token and a reason; deleting a whole project needs an admin or full token. It is snapshotted into the trash first, so it can be restored with kaiju_restore or by the owner.', { id: { type: 'string' }, reason: { type: 'string', description: 'Why, at least 3 characters.' } }, ['id', 'reason']),
  tool('kaiju_list_trash', 'Lists deleted records, removed comments and removed relationships that can still be restored. Read-only.', { project_id: { type: 'string' } }),
  tool('kaiju_restore', 'Restores a deleted record from the trash with its comments, relationships and the references that pointed at it, or a single removed comment or relationship (once the records it belongs to are back). Needs a manager, admin or full token.', { trash_id: { type: 'string' } }, ['trash_id']),
  tool('kaiju_import_documents', 'Reads LOCAL text files (.md, .markdown, .txt, .html) from this computer and stores them in the planner as documentation pages, so their content never has to pass through the chat. Each entry may name the component (part) and roadmap phase it belongs to, by name. Files over 300 KB are skipped. Existing pages with the same title are skipped, not overwritten. A large folder is sent in several requests; if one fails the answer lists the files not imported (not_imported): run the same call again. Also takes dry_run=true: it reports what would be added or skipped and saves nothing.', { project_id: { type: 'string' }, files: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, title: { type: 'string' }, section: { type: 'string', description: 'General, How the application is structured, Technical setup, Data storage, Integrations, Feature descriptions, Known limitations, Future improvements, Technical issues or Important decisions' }, part: { type: 'string' }, phase: { type: 'string' } }, required: ['path'] } } }, ['project_id', 'files']),
  tool('kaiju_upload_screenshots', 'Reads LOCAL picture files (png, jpg, gif, webp, up to 10 MB) and adds them to the planner as screenshots under a component, so the owner can see what something really looks like. Use real screenshots, not made-up pictures.', { project_id: { type: 'string' }, items: { type: 'array', items: { type: 'object', properties: { path: { type: 'string' }, part: { type: 'string', description: 'Component name' }, title: { type: 'string' }, caption: { type: 'string' }, source: { type: 'string', enum: ['Real screenshot', 'Mock-up', 'Reference from somewhere else'] } }, required: ['path'] } } }, ['project_id', 'items']),
  tool('kaiju_send_team_report', 'Sends a build loop\'s status report for one project to the planner\'s experimental "AI team page", replacing the previous one. Reads ONE LOCAL .json file (at most 1 MB) from this computer, so the report never has to pass through the chat. The file holds one object: generated_at (date and time, required), roles [{handle, name, job, model, now, last_result, last_at}], tasks [{id, title, status: ready|running|blocked|done|dropped, holder, bar}], feed [{at, from, text}], standup (text), scorecard [{label, value, ok}], needs_you [{text, at}]. Needs an admin or full token, and the owner must have turned the page on (Settings, Experimental).', { project_id: { type: 'string' }, path: { type: 'string' } }, ['project_id', 'path']),
  tool('kaiju_get_design', 'Reads the screen design of a component made in the planner\'s UI builder: its pages, the omarchy-ui components used, placeholder icons and the gaps in the kit. Returns a written spec to build from. Read-only. To draw a page yourself use kaiju_add_item with kind "page" and data {name, part_id, elements} where elements is a JSON string of [{type, props}]; kaiju_get_schema lists the element types and their properties under "page_elements".', { part_id: { type: 'string' } }, ['part_id']),
  tool('kaiju_list_issues', 'Lists QA issues (what is wrong, suggested fix, status, severity, where). Filter by status group (open, retest, closed, all), severity, and component; set inside=true to include everything nested in that component. Read-only.', { project_id: { type: 'string' }, status: { type: 'string', enum: ['open', 'retest', 'closed', 'all'] }, severity: { type: 'string', enum: ['Low', 'Medium', 'High', 'Blocker', 'Not set'] }, part_id: { type: 'string' }, inside: { type: 'boolean' } }, ['project_id']),
  tool('kaiju_get_issue', 'Reads one issue in full with its comments and component facts (version, repo, commit). Read-only.', { id: { type: 'string' } }, ['id']),
  tool('kaiju_issues_brief', 'Builds a Markdown work list of issues (what is wrong, steps, suggested fix, discussion) for a project or component, ready to act on. Read-only.', { project_id: { type: 'string' }, status: { type: 'string', enum: ['open', 'retest', 'closed', 'all'] }, part_id: { type: 'string' }, inside: { type: 'boolean' } }, ['project_id']),
  tool('kaiju_whoami', 'Tells you which token you are using and its power level (drafts, manager, admin or full). Any token. Read-only.', {}),
  tool('kaiju_needs_you', 'Lists what is waiting for the owner in a project: open decisions and questions, every draft that is not approved or was edited since it was approved, and issues marked "Fixed (needs retest)" (the "Needs you" page). While Chat is on, the questions Chat shows are listed apart, in "chat_waiting". Any token. Read-only.', { project_id: { type: 'string' } }, ['project_id']),
  tool('kaiju_approve', 'Approves ONE item (feature, decision, brief, project definition, ...) exactly as it is now, as if the owner pressed Approve. Needs an admin or full token. Use it only when the owner told you to approve this item.', { id: { type: 'string' } }, ['id']),
  tool('kaiju_approve_many', 'Approves several items of one project at once (the "Approve selected" button on Needs you). Decisions without a chosen solution and items without a name are skipped and reported. Needs an admin or full token. Only for items the owner told you to approve; at most 500.', { project_id: { type: 'string' }, ids: { type: 'array', items: { type: 'string' } } }, ['project_id', 'ids']),
  tool('kaiju_close_issue', 'Closes a QA issue as "Verified" (the fix was checked and works) or "Won\'t fix". Needs an admin or full token. The note (the evidence, e.g. what you retested) is required and kept as a comment.', { id: { type: 'string' }, verdict: { type: 'string', enum: ['Verified', "Won't fix"] }, note: { type: 'string', description: 'Why: what you checked, at least 3 characters.' } }, ['id', 'verdict', 'note']),
  tool('kaiju_confirm_link', 'Confirms a possible relationship (shown with confirmed=false in kaiju_get_project) so it counts as real. Needs an admin or full token.', { link_id: { type: 'string' } }, ['link_id']),
  tool('kaiju_assistant_settings', 'Reads the settings of the built-in Claude planning assistant, and with "enabled" or "model" changes them. Needs an admin or full token. The API key is never sent through here: the owner pastes it in Settings.', { enabled: { type: 'boolean' }, model: { type: 'string' } }),
  tool('kaiju_get_brief', 'Builds the implementation brief for a feature or task (approved information only, with "Questions Before Implementation"). Read-only. Use it as the instructions for coding work, and ask the owner about every open question.', { id: { type: 'string' } }, ['id']),
  tool('kaiju_read_chat', 'Reads a project\'s Chat as plain lines, oldest first: the owner\'s answers to your questions, their messages, the team\'s messages and the questions still waiting. Any token. Read-only. (When the owner has turned on Read and done marks, a read also records the time you last read the chat, and the owner\'s lines end with [message <id>] and whether you have marked them.) With "since" (a date and time, for example 2026-11-30T22:40:00Z) only what came after it. To ask the owner something, add a decision with kaiju_add_item (kind "decision", data {name, question, options}) and write the options one per line: at most 8 options, each under 120 characters, so the owner can answer with one tap. To send the owner a message, use kaiju_add_comment on the project id. Chat works only when the owner has turned it on (Settings, Experimental, "Chat").', { project_id: { type: 'string' }, since: { type: 'string', description: 'Optional. Only what came after this date and time.' } }, ['project_id']),
  tool('kaiju_mark_chat', 'Marks one of the owner\'s Chat messages so they can see what you did with it. After reading one of the owner\'s messages and starting on it, mark it "working"; when finished, mark it "done" with one short sentence in "note". Use the id in [message <id>] on the line from kaiju_read_chat. Needs an admin or full token. Works only when the owner has turned on Read and done marks (Settings, Experimental) and Chat.', { message_id: { type: 'string' }, state: { type: 'string', enum: ['working', 'done'] }, note: { type: 'string', description: 'Optional. One short sentence, at most 500 characters.' } }, ['message_id', 'state']),
];

class ApiFail extends Error { body: unknown; constructor(m: string, body: unknown) { super(m); this.body = body; } }
const unreachable = () => new Error(`Could not reach the planner at ${BASE}. Check KAIJU_URL and that it is running.`);
async function api(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<any> {
  if (!BASE || !TOKEN) throw new Error('KAIJU_URL and KAIJU_TOKEN must be set for this MCP server.');
  let res: Response;
  try {
    res = await fetch(BASE + path, { method, signal, headers: { authorization: `Bearer ${TOKEN}`, ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  } catch { throw unreachable(); }
  const text = await res.text();
  let json: any = null; try { json = text ? JSON.parse(text) : null; } catch { /* not json */ }
  if (!res.ok) throw new ApiFail(json?.error ?? `Planner answered ${res.status}`, json);
  return json;
}

/** Same rule as hasUnapprovedChanges in shared/schema.ts: a missing value counts as empty, and key order does not matter. */
const hasEdits = (data: any, approved: any): boolean => {
  if (!approved) return false;
  const d = data ?? {};
  for (const k of new Set([...Object.keys(d), ...Object.keys(approved)])) if ((d[k] ?? '') !== (approved[k] ?? '')) return true;
  return false;
};

const slim = (e: any) => ({
  id: e.id, title: e.title, status: e.status, approved: !!e.approved,
  has_unapproved_edits: hasEdits(e.data, e.approved),
  data: Object.fromEntries(Object.entries(e.data ?? {}).filter(([, v]) => v !== '')),
  needs_clarification: Object.keys(e.flags ?? {}),
  // Only on an add or update that named fields the record does not have.
  ...(e.ignored_fields ? { ignored_fields: e.ignored_fields } : {}),
});

const LISTED = ['feature', 'task', 'phase'];

/** kaiju_list_items: made from the same read as kaiju_get_project, so a token sees here exactly what it may see there. */
async function listItems(a: any): Promise<string> {
  const kind = norm(a.kind); const status = norm(a.status);
  if (kind && !LISTED.includes(kind)) throw new Error('"kind" must be "feature", "task" or "phase". Leave it out to list all three.');
  const s = await api('GET', `/api/projects/${encodeURIComponent(a.project_id)}/snapshot`);
  const kinds = kind ? [kind] : LISTED;
  const rows = kinds.flatMap((k) => (s[`${k}s`] as any[])
    .filter((e) => !status || norm(e.status) === status)
    .map((e) => ({ id: e.id, kind: k, name: e.title, status: e.status, approved: !!e.approved, parent: (k === 'task' && e.data.feature_id) || e.data.part_id || null })));
  if (status && !rows.length) {
    // A mistyped status must not read as "there is nothing to do".
    const defs = await api('GET', '/api/kinds');
    const known: string[] = [...new Set<string>(kinds.flatMap((k) => defs[k].statuses))];
    if (!known.some((x) => norm(x) === status)) throw new Error(`No ${kind || 'feature, task or phase'} can have the status "${a.status}". Use one of: ${known.join(', ')}.`);
  }
  return `[${rows.map((r) => JSON.stringify(r)).join(',\n')}]`; // one row per line keeps a large project short
}

/** kaiju_get_item: the record from the one-record read, without its earlier versions or what refers to it. */
async function getItem(a: any) {
  const id = String(a.id ?? '').trim();
  if (!id) throw new Error('Give the "id" of the record to read. kaiju_list_items shows ids.');
  let r: any;
  try { r = await api('GET', `/api/entities/${encodeURIComponent(id)}`); }
  catch (e) {
    if (e instanceof ApiFail && e.message === 'Not found') throw new Error(`There is no record with the id "${id}". Check the id; kaiju_list_items shows the ids of a project's features, tasks and phases.`);
    throw e;
  }
  const e = r.entity;
  return { ...slim(e), kind: e.kind, project_id: e.project_id, parent: (e.kind === 'task' && e.data.feature_id) || e.data.part_id || e.data.parent_id || null };
}

const TEXT_EXT = new Set(['.md', '.markdown', '.txt', '.html']);
const IMG_EXT: Record<string, string> = { '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.gif': 'image/gif', '.webp': 'image/webp' };
const norm = (v: unknown) => String(v ?? '').trim().toLowerCase();

/** Why a local file was skipped, as one plain sentence that says what to do next. Raw file system errors never reach the reader. */
class Skip extends Error {}
function statFile(path: string, limit: number, over: string): number {
  let st;
  try { st = statSync(path); } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    throw new Skip(code === 'ENOENT' || code === 'ENOTDIR' ? 'There is no file at this path. Check the path and try again.' : 'Could not read this file. Check the path and that you can open it.');
  }
  if (!st.isFile()) throw new Skip('This is a folder, not a file. Give the path of a file.');
  if (st.size > limit) throw new Skip(over);
  return st.size;
}
function readLocal<T>(read: () => T): T {
  try { return read(); } catch { throw new Skip('Could not read this file. Check the path and that you can open it.'); }
}
/** The reason shown for a skipped file. A refusal from the planner (the upload) is already plain and passes through. */
const skipReason = (e: unknown) => (e as Error).message;

async function upload(bytes: Buffer, name: string) {
  if (!BASE || !TOKEN) throw new Error('KAIJU_URL and KAIJU_TOKEN must be set for this MCP server.');
  let res: Response; let text: string;
  // A header cannot carry every character (macOS puts a narrow space in screenshot names), and fetch throws on those. Same rule as web/src/api.ts.
  const filename = name.replace(/[^\x20-\x7e\xa0-\xff]/g, '_');
  try {
    res = await fetch(BASE + '/api/files', { method: 'POST', headers: { authorization: `Bearer ${TOKEN}`, 'x-filename': filename }, body: new Uint8Array(bytes) });
    text = await res.text(); // a connection can also drop partway through the answer
  } catch { throw unreachable(); }
  let j: any = {}; try { j = JSON.parse(text); } catch { /* not json */ }
  if (!res.ok) throw new ApiFail(j?.error ?? `Upload answered ${res.status}`, j);
  return j.id as string;
}

/** The report in a local file. Anything that is not clearly a report is refused here and never leaves this computer. */
function readReport(file: unknown): object {
  const path = resolve(String(file ?? ''));
  const refuse = (why: string) => new Error(`${why} Nothing was sent.`);
  if (extname(path).toLowerCase() !== '.json') throw refuse('Only a .json file can be sent as a team report. Give the path of the report file.');
  /** A file system error becomes one plain sentence. */
  const fromDisk = <T>(read: () => T): T => { try { return read(); } catch { throw refuse(`Could not read a file at ${path}. Check the path and try again.`); } };
  const st = fromDisk(() => statSync(path));
  if (!st.isFile()) throw refuse(`${path} is not a file. Give the path of the report file.`);
  if (st.size > REPORT_MAX_BYTES) throw refuse('The report file is over 1 MB. Make it shorter, for example with fewer messages, and send it again.');
  const raw = fromDisk(() => readFileSync(path, 'utf8'));
  let report: any;
  try { report = JSON.parse(raw.replace(/^\uFEFF/, '')); } catch { throw refuse('The report file is not valid JSON. Write it again and retry.'); }
  if (!report || typeof report !== 'object' || Array.isArray(report) || !report.generated_at) throw refuse('That file is not a team report: it needs to be one JSON object with "generated_at". Check that you chose the report file.');
  return report;
}

const CHAT_IS_OFF = 'Chat is turned off in this planner, so there is nothing to read. The owner can turn it on in the app: Settings, Experimental, "Chat". Until then, read the owner\'s answers with kaiju_get_comments and kaiju_needs_you.';
const CHAT_PAGES = 20; // at most 1000 entries in one read
/** A time from the planner as "2026-11-30 22:40" (UTC). */
const when = (iso: string) => String(iso ?? '').replace('T', ' ').slice(0, 16);
/** One line per Chat entry; the lines after the first of a long message are indented. */
function chatLine(e: any, receipts = false): string {
  const indent = (t: string) => String(t ?? '').replace(/\n/g, '\n    ');
  /** With Read and done marks on, the owner's lines end with the id to mark and where the mark stands. */
  const mark = receipts && e.id ? ` [message ${e.id}] (${e.mark === 'done' ? 'done' : e.mark === 'working' ? 'working on it' : 'not marked yet'})` : '';
  if (e.type === 'answered') return `${when(e.at)} You chose "${e.chosen}" for "${e.title}"${e.note ? `: ${indent(e.note)}` : ''}${e.latest ? '' : ' (changed later)'} [decision ${e.decision_id}]${mark}`;
  if (e.type === 'card') {
    const options = e.options?.length ? ` Options: ${e.options.join(' | ')}.` : '';
    const suggested = e.state === 'suggested' ? ` Claude suggested "${e.chosen}".` : '';
    const prose = e.buttons ? '' : ' The options are not written one per line (at most 8, each under 120 characters), so the owner can only answer in writing.';
    const question = String(e.question ?? '').trim();
    return `${when(e.at)} Waiting for the owner's answer to "${e.title}"${question ? `: ${indent(question)}${/[.?!:]$/.test(question) ? '' : '.'}` : '.'}${options}${suggested}${prose} [decision ${e.decision_id}]`;
  }
  return `${when(e.at)} ${e.author}${e.decision_title ? ` on "${e.decision_title}"` : ''}: ${indent(e.body)}${e.decision_id ? ` [decision ${e.decision_id}]` : ''}${mark}`;
}
/** kaiju_mark_chat: the planner's plain refusals come back unchanged; "off" says where to turn the marks on. */
async function markChat(a: any): Promise<string> {
  try {
    const r = await api('POST', `/api/comments/${encodeURIComponent(a.message_id)}/mark`, { state: a.state, ...(a.note == null ? {} : { note: a.note }) });
    return `Marked as ${r.mark === 'done' ? 'done' : 'working on it'}.`;
  } catch (e) {
    if (e instanceof ApiFail && (e.body as any)?.code === 'off') return `${e.message} Read and done marks are off, so nothing was marked. The owner can turn them on in the app: Settings, Experimental, "Read and done marks in Chat".`;
    throw e;
  }
}
/** The oldest entry that is not a waiting question: the next older page starts there. */
const oldest = (l: any[]): string => (l.find((e) => e.type !== 'card') ?? l[0])?.at ?? '';
/** kaiju_read_chat: the Chat feed as plain lines. With "since", earlier pages are read until that time is reached. */
async function readChat(a: any): Promise<string> {
  const since = a.since == null || a.since === '' ? null : String(a.since);
  if (since !== null && Number.isNaN(Date.parse(since))) throw new Error('"since" must be a date and time, for example 2026-11-30T22:40:00Z. Leave it out to read the latest entries.');
  const after = since === null ? '' : new Date(Date.parse(since)).toISOString();
  const path = `/api/projects/${encodeURIComponent(a.project_id)}/chat`;
  const entries: any[] = []; let first: any;
  let older = false;
  try {
    for (let n = 0, before = ''; n < CHAT_PAGES; n++) {
      const page = await api('GET', before ? `${path}?before=${encodeURIComponent(before)}` : path);
      first ??= page;
      entries.unshift(...page.entries);
      entries.sort((x, y) => (x.at < y.at ? -1 : x.at > y.at ? 1 : 0)); // a waiting question can be older than the messages on its page
      older = !!page.has_more;
      if (!older || !page.entries.length || since === null || oldest(page.entries) <= after) break;
      before = oldest(page.entries);
    }
  } catch (e) {
    if (e instanceof ApiFail && (e.body as any)?.code === 'off') return CHAT_IS_OFF;
    throw e;
  }
  const shown = since === null ? entries : entries.filter((e) => e.at > after);
  const waiting = first.waiting === 1 ? '1 question is' : `${first.waiting} questions are`;
  const lines = [`Chat: ${waiting} waiting for the owner's answer. Times are UTC, oldest first.`];
  if (older && (since === null || oldest(entries) > after)) lines.push(since === null ? 'Older entries are not shown. Give "since" to read further back.' : 'Only the latest entries since then are shown.');
  lines.push(...shown.map((e) => chatLine(e, first.receipts === true)));
  if (!shown.length) lines.push(since === null ? 'Nothing in Chat yet.' : `Nothing new since ${when(after)}.`);
  return lines.join('\n');
}

// A call that sends its fields beside "id" (or "kind") instead of inside "data" would save nothing and still look
// successful. When "data" is missing or empty and the call carries arguments the tool does not know, say so
// before anything is sent to the planner. A "data" that is not an object is left to the planner's own answer.
function refuseBesideData(name: string, a: any) {
  const props = TOOLS.find((t) => t.name === name)?.inputSchema.properties as Record<string, unknown> | undefined;
  if (!props || !('data' in props) || !a || typeof a !== 'object') return;
  const d = a.data;
  const empty = d === undefined || d === null || (typeof d === 'object' && !Array.isArray(d) && Object.keys(d).length === 0);
  if (!empty) return;
  const stray = Object.keys(a).filter((k) => !(k in props));
  if (!stray.length) return;
  const list = stray.map((k) => `"${k}"`).join(', ');
  throw new Error(`Nothing was saved. ${list} ${stray.length === 1 ? 'was' : 'were'} sent next to "${name === 'kaiju_update_item' ? 'id' : 'kind'}", where the planner ignores ${stray.length === 1 ? 'it' : 'them'}. Put ${stray.length === 1 ? 'it' : 'them'} inside "data", for example data: { ${stray.map((k) => `"${k}": …`).join(', ')} }, and send the call again.`);
}

async function call(name: string, a: any): Promise<unknown> {
  if (name === 'kaiju_add_item' || name === 'kaiju_update_item') refuseBesideData(name, a);
  switch (name) {
    case 'kaiju_get_schema': {
      // An older planner has no element list yet: the answer then simply leaves it out.
      const [kinds, level, elements] = await Promise.all([api('GET', '/api/kinds'), powerLevel(), api('GET', '/api/page-elements').catch(() => null)]);
      return { rules: rulesFor(level), kinds: Object.fromEntries(Object.values<any>(kinds).filter((k) => k.kind !== 'brief').map((k) => [k.kind, { label: k.label, help: k.help, statuses: k.statuses, fields: k.fields.filter((f: any) => !f.hidden).map((f: any) => ({ key: f.key, label: f.label, type: f.type, options: f.options, help: f.help })) }])), link_types: ['depends_on', 'related'], ...(Array.isArray(elements) ? { page_elements: { help: 'The element types of a design page. For kaiju_add_item with kind "page", data.elements is a JSON string of [{"type", "props"}]: give each element a "type" from this list and put its properties in "props" by key, every value a string (a bool is "true" or "false"; a select takes one of its options; an options value is comma separated). A type that is not listed is refused; a key that is not listed is dropped.', types: elements } } : {}) };
    }
    case 'kaiju_list_projects': {
      const ov = await api('GET', '/api/overview');
      return ov.map((x: any) => ({ id: x.project.id, name: x.project.title, stage: x.project.status, definition_approved: !!x.project.approved, features: x.summary.features, completed: x.summary.featuresCompleted, open_tasks: x.summary.tasksOpen, open_questions: x.summary.openQuestions.length, needs_you_questions: x.summary.questions?.length, progress_percent: x.summary.progress }));
    }
    case 'kaiju_get_project': {
      const s = await api('GET', `/api/projects/${encodeURIComponent(a.project_id)}/snapshot`);
      return { project: slim(s.project), parts: s.parts.map(slim), features: s.features.map(slim), tasks: s.tasks.map(slim), phases: s.phases.map(slim), decisions: s.decisions.map(slim), docs: s.docs.map(slim), debt: s.debt.map(slim), issues: (s.issues ?? []).map(slim), qa: (s.qa ?? []).map(slim), screenshots: (s.shots ?? []).map(slim), pages: (s.pages ?? []).map((p: any) => ({ id: p.id, name: p.title, component: p.data.part_id })),
        relationships: s.links.map((l: any) => ({ id: l.id, from_id: l.from_id, to_id: l.to_id, type: l.type, confirmed: l.confirmed, source: l.source })), summary: { progress_percent: s.summary.progress, open_questions: s.summary.openQuestions } };
    }
    case 'kaiju_list_items': return listItems(a);
    case 'kaiju_get_item': return getItem(a);
    case 'kaiju_bulk_import': return api('POST', '/api/bulk', a);
    case 'kaiju_add_item': return slim(await api('POST', '/api/entities', { kind: a.kind, project_id: a.project_id, data: a.data }));
    case 'kaiju_update_item': return slim(await api('PATCH', `/api/entities/${encodeURIComponent(a.id)}`, { data: a.data }));
    case 'kaiju_suggest_link': return api('POST', '/api/links', { project_id: a.project_id, from_id: a.from_id, to_id: a.to_id, type: a.type, note: a.reason, source: 'ai' });
    case 'kaiju_set_status': return slim(await api('POST', `/api/entities/${encodeURIComponent(a.id)}/status`, { status: a.status, note: a.note }));
    case 'kaiju_add_comment': return api('POST', `/api/entities/${encodeURIComponent(a.id)}/comments`, { body: a.body });
    case 'kaiju_get_comments': return api('GET', `/api/entities/${encodeURIComponent(a.id)}/comments`);
    case 'kaiju_delete_item': return api('DELETE', `/api/entities/${encodeURIComponent(a.id)}?reason=${encodeURIComponent(a.reason ?? '')}`);
    case 'kaiju_list_trash': return api('GET', `/api/trash${a.project_id ? `?project=${encodeURIComponent(a.project_id)}` : ''}`);
    case 'kaiju_restore': return slim(await api('POST', `/api/trash/${encodeURIComponent(a.trash_id)}/restore`, {}));
    case 'kaiju_import_documents': {
      // Refused here, before any file is read: the planner never sees these arguments, so it cannot refuse them itself.
      const misspelled = ['dryRun', 'dry-run'].find((k) => Object.hasOwn(a, k));
      if (misspelled) throw new Error(`Nothing was saved: "${misspelled}" is not understood. Write it as "dry_run": send true to preview, or false (or leave it out) to import.`);
      const preview: unknown = a.dry_run ?? false;
      if (typeof preview !== 'boolean') throw new Error('Nothing was saved: "dry_run" must be true or false, without quotes. Send true to preview, or false (or leave it out) to import.');
      const docs: any[] = []; const paths: string[] = []; const skipped: { path: string; reason: string }[] = [];
      for (const f of a.files ?? []) {
        const path = resolve(String(f.path)); const ext = extname(path).toLowerCase();
        try {
          if (!TEXT_EXT.has(ext)) throw new Skip('This file was not imported: only .md, .txt and .html files are imported. Give a file of one of those types.');
          statFile(path, 300_000, 'The file is over 300 KB, so it was not imported. Split it into smaller files.');
          docs.push({ name: f.title || basename(path, ext).replace(/[-_]+/g, ' '), section: f.section || 'General', body: readLocal(() => readFileSync(path, 'utf8')), part: f.part, phase: f.phase });
          paths.push(path);
        } catch (e) { skipped.push({ path, reason: skipReason(e) }); }
      }
      // The planner takes at most 5 MB and 500 items per request: send in batches that stay well under both.
      const batches: number[][] = []; let cur: number[] = []; let bytes = 0;
      docs.forEach((d, i) => {
        const size = Buffer.byteLength(JSON.stringify(d), 'utf8') + 1;
        if (cur.length && (cur.length >= IMPORT_BATCH_ITEMS || bytes + size > IMPORT_BATCH_BYTES)) { batches.push(cur); cur = []; bytes = 0; }
        cur.push(i); bytes += size;
      });
      if (cur.length) batches.push(cur);
      const r: any = { created: [], skipped: [], warnings: [] };
      // A preview keeps nothing between requests, so a title repeated in a later one has to be caught here.
      const earlier = new Set<string>();
      for (let b = 0; b < batches.length; b++) {
        const idx = batches[b];
        try {
          const part: any = await api('POST', '/api/bulk', { project_id: a.project_id, docs: idx.map((i) => docs[i]), ...(preview ? { dry_run: true } : {}) });
          if (preview) {
            const repeated = (c: any) => earlier.has(norm(c.title));
            part.skipped = [...(part.skipped ?? []), ...(part.created ?? []).filter(repeated).map((c: any) => ({ kind: c.kind, title: c.title, reason: 'already exists. Not changed.' }))];
            part.created = (part.created ?? []).filter((c: any) => !repeated(c));
            for (const c of part.created) earlier.add(norm(c.title));
          }
          for (const k of Object.keys(part)) if (!['created', 'skipped', 'warnings'].includes(k)) r[k] = part[k];
          r.created.push(...(part.created ?? [])); r.skipped.push(...(part.skipped ?? []));
          // A batch counts docs from 0: name the file, so the warning still points at the right one.
          r.warnings.push(...(part.warnings ?? []).map((w: string) => w.replace(/^docs\[(\d+)\]/, (m, n) => paths[idx[Number(n)]] ? `docs[${idx[Number(n)]}] (${paths[idx[Number(n)]]})` : m)));
        } catch (e) {
          if (b === 0) throw e;
          if (preview) throw new Error(`Nothing was saved. The preview could not be finished: ${(e as Error).message} Run the same call again.`);
          const why = (e as Error).message;
          const left = batches.slice(b).flat().map((i) => paths[i]);
          r.not_imported = left.map((path) => ({ path, reason: `Not imported: ${why}` }));
          r.message = `Only part of the files were imported: ${r.created.length} added, ${left.length} not imported (${why}). Run the same call again: pages that already exist are skipped, so only the missing files are added.`;
          break;
        }
      }
      r.skipped = [...r.skipped, ...skipped.map((x) => ({ kind: 'file', title: x.path, reason: x.reason }))];
      if (preview) { r.dry_run = true; r.message = 'This was a preview: nothing was saved. To import, run the same call without dry_run.'; }
      return r;
    }
    case 'kaiju_upload_screenshots': {
      const parts: any[] = await api('GET', `/api/entities?project=${encodeURIComponent(a.project_id)}&kind=part`);
      const added: string[] = []; const skipped: { path: string; reason: string }[] = [];
      for (const it of a.items ?? []) {
        const path = resolve(String(it.path)); const ext = extname(path).toLowerCase();
        try {
          if (!IMG_EXT[ext]) throw new Skip('This file was not added: only png, jpg, gif and webp pictures are added. Give a picture of one of those types.');
          statFile(path, 10 * 1024 * 1024, 'The picture is over 10 MB, so it was not added. Make it smaller, for example save it as JPEG.');
          const part = it.part ? parts.find((p) => norm(p.title) === norm(it.part)) : undefined;
          if (it.part && !part) throw new Skip(`This project has no component named "${it.part}". Check the name with kaiju_get_project, or leave "part" out.`);
          const bytes = readLocal(() => readFileSync(path));
          const file = await upload(bytes, basename(path));
          const e = await api('POST', '/api/entities', { kind: 'shot', project_id: a.project_id, data: { name: it.title || basename(path, ext).replace(/[-_]+/g, ' '), part_id: part?.id ?? '', file, caption: it.caption ?? '', source: it.source ?? 'Real screenshot', taken_on: new Date(statSync(path).mtimeMs).toISOString().slice(0, 10) } });
          added.push(e.title);
        } catch (e) { skipped.push({ path, reason: (e as Error).message }); }
      }
      return { added, skipped };
    }
    case 'kaiju_send_team_report': {
      const { counts } = await api('POST', `/api/projects/${encodeURIComponent(a.project_id)}/team-report`, readReport(a.path));
      const n = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;
      return `Sent: ${n(counts.roles, 'role')}, ${n(counts.tasks, 'task')}, ${n(counts.messages, 'message')}`;
    }
    case 'kaiju_get_design': return api('GET', `/api/entities/${encodeURIComponent(a.part_id)}/design-spec`);
    case 'kaiju_list_issues': {
      const q = new URLSearchParams(); if (a.status) q.set('status', a.status); if (a.severity) q.set('severity', a.severity); if (a.part_id) q.set('part', a.part_id); if (a.inside) q.set('inside', '1');
      const rows = await api('GET', `/api/projects/${encodeURIComponent(a.project_id)}/issues?${q}`);
      return rows.map((r: any) => ({ id: r.issue.id, title: r.issue.title, status: r.issue.status, severity: r.issue.data.severity || 'Not set', type: r.issue.data.type || 'Bug', where: r.where, problem: r.issue.data.problem ?? '', suggested_fix: r.issue.data.fix ?? '', fix_written_by: r.issue.data.fix ? (r.issue.prov.fix === 'ai' ? 'Claude (suggestion)' : 'owner') : null, comments: r.comment_count }));
    }
    case 'kaiju_get_issue': {
      const [brief, comments] = await Promise.all([api('GET', `/api/entities/${encodeURIComponent(a.id)}/issue-brief`), api('GET', `/api/entities/${encodeURIComponent(a.id)}/comments`)]);
      return { markdown: brief.markdown, comments };
    }
    case 'kaiju_issues_brief': {
      const q = new URLSearchParams(); q.set('status', a.status ?? 'open'); if (a.part_id) q.set('part', a.part_id); if (a.inside) q.set('inside', '1');
      return api('GET', `/api/projects/${encodeURIComponent(a.project_id)}/issues-brief?${q}`);
    }
    case 'kaiju_get_brief': return api('GET', `/api/entities/${encodeURIComponent(a.id)}/brief`);
    case 'kaiju_whoami': return api('GET', '/api/whoami');
    case 'kaiju_read_chat': return readChat(a);
    case 'kaiju_mark_chat': return markChat(a);
    case 'kaiju_needs_you': return api('GET', `/api/projects/${encodeURIComponent(a.project_id)}/attention`);
    case 'kaiju_approve': return slim(await api('POST', `/api/entities/${encodeURIComponent(a.id)}/approve`, {}));
    case 'kaiju_approve_many': return api('POST', `/api/projects/${encodeURIComponent(a.project_id)}/approve-many`, { ids: a.ids });
    case 'kaiju_close_issue': {
      if (a.verdict !== 'Verified' && a.verdict !== "Won't fix") throw new Error('verdict must be "Verified" or "Won\'t fix".');
      if (String(a.note ?? '').trim().length < 3) throw new Error('Say why in "note" (at least 3 characters).');
      const me = await api('GET', '/api/whoami');
      if (me.scope !== 'admin' && me.scope !== 'full') throw new Error(`This token cannot do that. Closing an issue as Verified or Won't fix needs an "admin" or "full" token; this one is "${me.scope}". Ask the owner to do it in the app, or set "Fixed (needs retest)" with kaiju_set_status instead.`);
      const issue = await api('GET', `/api/entities/${encodeURIComponent(a.id)}`);
      if (issue.entity.kind !== 'issue') throw new Error('That is not an issue.');
      return slim(await api('POST', `/api/entities/${encodeURIComponent(a.id)}/status`, { status: a.verdict, note: a.note }));
    }
    case 'kaiju_confirm_link': return api('POST', `/api/links/${encodeURIComponent(a.link_id)}/confirm`, {});
    case 'kaiju_assistant_settings': {
      const change: Record<string, unknown> = {};
      if (typeof a.enabled === 'boolean') change.enabled = a.enabled;
      if (typeof a.model === 'string') change.model = a.model;
      if (Object.keys(change).length) await api('POST', '/api/ai/settings', change);
      return api('GET', '/api/ai/status');
    }
    default: throw new Error(`Unknown tool ${name}`);
  }
}

// ---------- MCP over stdio ----------
const send = (m: unknown) => process.stdout.write(JSON.stringify(m) + '\n');
const rl = createInterface({ input: process.stdin });
let pending = 0; let closed = false;
const maybeExit = () => { if (closed && pending === 0) process.exit(0); };
rl.on('close', () => { closed = true; maybeExit(); });

rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg: any;
  try { msg = JSON.parse(line); } catch { return send({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  const { id, method, params } = msg;
  if (id === undefined) return; // notification
  pending++;
  try {
    // The connect command in Settings sets KAIJU_CHECK for one start, so the planner sees the token being used and can
    // show "Connected". Not on every start: a revoked token would count as a failed attempt each time, and enough of
    // those make the planner refuse unknown tokens from this address for a while. So the check start reads the token's power
    // level (5 s at most) and remembers it, and an ordinary start words its instructions from what it remembered.
    // Nothing read or remembered: the cautious instructions, and kaiju_get_schema gives the rules for the level.
    if (method === 'initialize') {
      let level: string | null;
      if (process.env.KAIJU_CHECK === '1') { level = await powerLevel(); if (level) rememberLevel(level); }
      else level = rememberedLevel();
      send({ jsonrpc: '2.0', id, result: { protocolVersion: params?.protocolVersion ?? '2025-06-18', capabilities: { tools: {} }, serverInfo: { name: 'kaiju-planner', version: VERSION }, instructions: rulesFor(level) } });
    }
    else if (method === 'ping') send({ jsonrpc: '2.0', id, result: {} });
    else if (method === 'tools/list') send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    else if (method === 'tools/call') {
      try {
        const out = await call(params?.name, params?.arguments ?? {});
        send({ jsonrpc: '2.0', id, result: { content: [{ type: 'text', text: typeof out === 'string' ? out : JSON.stringify(out, null, 2) }] } });
      } catch (e) {
        const extra = e instanceof ApiFail && e.body && typeof e.body === 'object' ? '\n' + JSON.stringify(e.body) : '';
        send({ jsonrpc: '2.0', id, result: { isError: true, content: [{ type: 'text', text: (e as Error).message + extra }] } });
      }
    } else send({ jsonrpc: '2.0', id, error: { code: -32601, message: `Method not found: ${method}` } });
  } finally { pending--; maybeExit(); }
});
// End of the Kaiju connector
