// The QML reader behind "Pages from code", run through kaiju_pages_from_code against a planner in this process:
// each check reads the pages the planner stored, and the skip reasons and warnings the tool answered with.
import test from 'node:test';
import assert from 'node:assert/strict';
import { serve } from '@hono/node-server';
import type { AddressInfo } from 'node:net';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { openDb } from '../server/db.ts';
import { Store } from '../server/store.ts';
import { Auth, ApiTokens } from '../server/auth.ts';
import { createApp } from '../server/app.ts';
import { saveExperimentalSettings } from '../server/experimental.ts';
import { ELEMENTS, newEl, parseElements } from '../shared/uikit.ts';
import type { El } from '../shared/uikit.ts';
import { mcpClient } from './mcp-client.ts';

// Modelled on omarchy-oled-corners/CornersPanel.qml.
const PANEL = `import QtQuick
import "ui"

// A comment with braces } } { and a "quote
FocusScope {
  id: panel
  property var surfaceHost: null
  signal closeRequested()
  readonly property var rows: {
    var out = [{ monitor: "", label: "All monitors" }]
    return out
  }
  readonly property string keysTip: "keys { and }"
  function ownRadius(monitor) { return integration ? integration.radiusOf(monitor) : -1 }
  Keys.onPressed: function (event) {
    if (event.key === Qt.Key_F) { event.accepted = true }
  }
  UKeys {
    anchors.fill: parent
    onCloseRequested: panel.closeRequested()
    Column {
      id: page
      Item {
        Text { text: "OLED corners"; color: panel.theme.label }
        UClose { onActivated: panel.closeRequested() }
      }
      USection {
        theme: panel.theme
        title: "Corner radius" /* a } in a block comment */
        first: true
        Repeater {
          model: panel.rows
          ColumnLayout {
            required property var modelData
            Rectangle { Behavior on color { ColorAnimation { duration: 1 } } }
            URow {
              id: row
              label: line.modelData.label
              value: line.follows ? "Following" : ""
              UStepper {
                id: step
                label: line.modelData.label + " radius"
                from: 0
                to: 120
                value: panel.shownRadius(line.modelData.monitor)
                unit: " px"
                onModified: function (next) { panel.selected = line.index }
                UTip { text: panel.keysTip; placement: "foot" }
              }
              trailing: UButton {
                text: "Follow"
                enabled: !line.follows
                onClicked: {
                  panel.selected = line.index
                }
              }
            }
          }
        }
      }
      UNotice {
        visible: !!panel.integration && !panel.integration.writable
        tone: "warning"
        text: "panel.json is not valid JSON. Fix or delete it { now }."
      }
      UTip { width: page.width; line: true }
    }
  }
}
`;

/** Every UI kit component the element list knows, once. */
const KITS = [...new Set(ELEMENTS.map((e) => e.kit).filter((k): k is string => !!k?.startsWith('U')))];

/** Starts a planner with the setting on and a connector. The returned function writes the files, draws them into a new project and reads back what was stored. */
async function reader(t: test.TestContext) {
  const db = openDb(':memory:'); const store = new Store(db); const auth = new Auth(db); auth.setPassword('correct horse battery');
  const { token } = new ApiTokens(db).create('loop', 'drafts');
  const server = serve({ fetch: createApp({ store, auth }).fetch, port: 0, hostname: '127.0.0.1' });
  await new Promise((r) => server.once('listening', r));
  const root = mkdtempSync(join(tmpdir(), 'kaiju-qml-'));
  const { call, kill } = mcpClient({ HOME: root, USERPROFILE: root, KAIJU_CHECK: '', KAIJU_URL: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, KAIJU_TOKEN: token });
  t.after(() => { kill(); server.close(); rmSync(root, { recursive: true, force: true }); });
  saveExperimentalSettings(db, { pages_from_code: true });
  return async (files: Record<string, string>) => {
    const pid = store.create({ kind: 'project', data: { name: 'P' } }).id;
    store.create({ kind: 'part', project_id: pid, data: { name: 'Screens' } });
    const dir = mkdtempSync(join(root, 'plugin-'));
    const paths = Object.entries(files).map(([name, text]) => {
      const path = join(dir, name);
      mkdirSync(dirname(path), { recursive: true }); writeFileSync(path, text);
      return path;
    });
    const m = await call('tools/call', { name: 'kaiju_pages_from_code', arguments: { project_id: pid, part: 'Screens', files: paths } });
    assert.ok(!m.result.isError, m.result.content[0].text);
    const r = JSON.parse(m.result.content[0].text);
    const stored = store.list({ project_id: pid, kind: 'page' });
    return {
      pages: (r.added as string[]).map((name) => ({ name, elements: JSON.parse(stored.find((p) => p.title === name)!.data.elements) as El[] })),
      skipped: (r.skipped as { file: string; reason: string }[]).map((x) => ({ file: relative(dir, x.file), reason: x.reason })),
      warnings: r.warnings as string[],
    };
  };
}

/** The elements drawn for one file holding this QML. */
async function drawer(t: test.TestContext) {
  const read = await reader(t);
  return async (qml: string) => (await read({ 'CornersPanel.qml': `Item { ${qml} }` })).pages[0].elements;
}

const types = (els: El[]) => els.map((e) => e.type);

test('the corners panel becomes its section, stepper, tip, button, notice and tip, in the code\'s order', async (t) => {
  const r = await (await reader(t))({ 'CornersPanel.qml': PANEL });
  assert.equal(r.pages.length, 1);
  assert.equal(r.pages[0].name, 'Corners panel (from code)');
  const els = r.pages[0].elements;
  assert.deepEqual(types(els), ['section', 'stepper', 'tip', 'button', 'notice', 'tip'], 'the Repeater delegate is drawn once, through ColumnLayout');
  const [section, stepper, tip, button, notice, foot] = els.map((e) => e.props);
  assert.equal(section.title, 'Corner radius');
  assert.equal(stepper.label, '{label}', 'the row\'s label');
  assert.deepEqual([stepper.from, stepper.to, stepper.unit, stepper.value, stepper.step], ['0', '120', ' px', '{monitor}', '1']);
  assert.deepEqual([tip.text, tip.placement], ['{keysTip}', 'foot']);
  assert.equal(button.label, 'Follow', 'UButton "text" is the button\'s label');
  assert.deepEqual([notice.text, notice.tone], ['panel.json is not valid JSON. Fix or delete it { now }.', 'warning']);
  assert.equal(foot.text, 'A helpful hint.', 'a property the code does not set keeps the kit default');
  assert.deepEqual(r.warnings, ['Corners panel (from code): left out because they are not UI kit pieces: Text.']);
  assert.deepEqual(parseElements(JSON.stringify(els)), els);
});

test('a row with a control becomes that control; any other row stays a row', async (t) => {
  const only = await drawer(t);
  for (const [kit, type] of [['USwitch', 'switch'], ['UStepper', 'stepper'], ['UPick', 'dropdown'], ['USegmented', 'selector'], ['UField', 'field']]) {
    const els = await only(`URow { label: "Name"; ${kit} { label: "inner" } }`);
    assert.deepEqual(types(els), [type]);
    assert.equal(els[0].props.label, 'Name');
  }
  assert.deepEqual(types(await only('URow { label: "A"; trailing: USwitch {} }')), ['switch']);
  const plain = await only('URow { label: "A"; detail: "B"; clickable: true; trailing: UButton { text: "Go" } }');
  assert.deepEqual(types(plain), ['row', 'button']);
  assert.deepEqual([plain[0].props.label, plain[0].props.detail, plain[0].props.clickable], ['A', 'B', 'true']);
  // A control that is not a direct child does not take the row over.
  assert.deepEqual(types(await only('URow { Row { USwitch {} } }')), ['row', 'switch']);
});

test('literals are kept and anything worked out at run time becomes {its last name}', async (t) => {
  const only = await drawer(t);
  // One button per expression, all in one file.
  const cases = [
    ['line.modelData.label', '{label}'],
    ['"One " + "two"', 'One two'],
    ['qsTr("Save")', 'Save'],
    ['"Radius " + root.radius', '{radius}'],
    ['`Hello ${user.name}`', '{name}'],
    ["'say \\\"hi\\\" // not a comment'", 'say "hi" // not a comment'],
    ['root.on\n  ? "On"\n  : root.offText', '{offText}'],
    [JSON.stringify('x'.repeat(900)), 'x'.repeat(500)],
  ];
  const els = await only(cases.map(([code]) => `UButton { text: ${code} }`).join('\n'));
  assert.deepEqual(els.map((e) => e.props.label), cases.map(([, want]) => want));
  const [choices, stepper] = await only('USegmented { options: ["Small", "Large"] } UStepper { from: -5 }');
  assert.equal(choices.props.options, 'Small, Large');
  assert.equal(stepper.props.from, '-5');
});

test('braces in strings, comments and regular expressions do not break the scan', async (t) => {
  const els = await (await drawer(t))(`
    enum Mode { Off, On }
    property var re: /[{}"]+/g // }
    onWidthChanged: { var s = "}}}"; count++ }
    USection { title: "a { b" }
    /* UButton { text: "commented out" } */
    UNotice { text: '} done' }`);
  assert.deepEqual(types(els), ['section', 'notice']);
  assert.equal(els[1].props.text, '} done');
});

test('unknown wrappers, lists of objects and delegates are walked into', async (t) => {
  const els = await (await drawer(t))('ListView { delegate: Component { Item { URow { label: "r" } } } } Item { data: [ UTip {}, UEmpty {} ] }');
  assert.deepEqual(types(els), ['row', 'tip', 'empty']);
});

test('a page header comes from UBack, titled by the first literal title or the file name', async (t) => {
  const only = await drawer(t);
  assert.equal((await only('UBack {} USection { title: "S" }'))[0].props.title, 'Corners panel');
  assert.equal((await only('property string title: "Settings"; UBack {}'))[0].props.title, 'Settings');
});

test('the kit\'s own files and files with no kit pieces are skipped with a reason', async (t) => {
  const r = await (await reader(t))({ 'ui/URow.qml': 'URow {}', 'Surface.qml': 'Item { Text { text: "x" } UClose {} }', 'ui/Updates.qml': 'URow {}' });
  assert.deepEqual(r.skipped, [
    { file: 'ui/URow.qml', reason: 'part of the UI kit itself' },
    { file: 'Surface.qml', reason: 'no UI kit pieces found' },
  ]);
  assert.deepEqual(r.pages.map((p) => p.name), ['Updates (from code)']);
  assert.deepEqual(r.warnings, []);
});

test('a file nested far too deeply is skipped, and the others are still read', async (t) => {
  const r = await (await reader(t))({ 'Deep.qml': 'Item {'.repeat(5000), 'Ok.qml': 'URow {}' });
  assert.match(r.skipped[0].reason, /could not be read as QML/);
  assert.deepEqual(r.pages.map((p) => p.name), ['Ok (from code)']);
});

test('more than 200 pieces are cut to 200 with a warning', async (t) => {
  const r = await (await reader(t))({ 'Long.qml': `Item { ${'URow {}\n'.repeat(201)} }` });
  assert.equal(r.pages[0].elements.length, 200);
  assert.match(r.warnings[0], /201 pieces found.*only the first 200 were kept/);
});

test('page names are the file name in words', async (t) => {
  const r = await (await reader(t))({ 'CornersPanel.qml': 'URow {}', 'VPNPanel.qml': 'URow {}', 'notch_settings.qml': 'URow {}' });
  assert.deepEqual(r.pages.map((p) => p.name), ['Corners panel (from code)', 'VPN panel (from code)', 'Notch settings (from code)']);
});

test('every kit component becomes the first element with that kit, with that element\'s defaults', async (t) => {
  const els = await (await drawer(t))(KITS.map((kit) => `${kit} {}`).join('\n'));
  assert.deepEqual(types(els), KITS.map((kit) => ELEMENTS.find((e) => e.kit === kit)!.type));
  // The header's title is the one value the reader fills in itself.
  assert.deepEqual(els.map((e) => e.props), els.map((e) => ({ ...newEl(e.type).props, ...(e.type === 'header' ? { title: 'Corners panel' } : {}) })));
  const first = (kit: string) => els[KITS.indexOf(kit)].type;
  assert.deepEqual(['UStepper', 'USegmented', 'UButton', 'UBack'].map(first), ['stepper', 'selector', 'button', 'header']);
});

test('every kit component the reader maps exists in the element list', () => {
  const table = /const QML_KITS[^\n]*\{\n([\s\S]*?)\n\};/.exec(readFileSync('mcp/server.ts', 'utf8'))![1];
  assert.deepEqual([...table.matchAll(/^ {2}(\w+):/gm)].map((m) => m[1]).sort(), [...KITS].sort());
});
