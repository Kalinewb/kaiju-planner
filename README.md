# Kaiju Planner

A personal planning tool for software projects. You describe what you want, it helps you organise it, and **you approve every requirement**. Approved information can then be turned into a clear brief for Claude Code.

It is not a to-do list. It covers the path from an idea to features, tasks, a roadmap, decisions and documentation, without assuming you know how software development works.

## Getting started

1. **Start Kaiju** if it is not running yet. Pick one of the three ways: [on your own computer](#run-it-on-your-own-computer), [with Docker](#run-it-with-docker) or [on a Proxmox server](#install-on-proxmox).
2. **Open the address** Kaiju shows you, set your password if it asks, and press **Log in**. The button reads **Logging in…** while the password is checked.
   Until you have a project, the **Overview** shows your first steps.
3. **Make your first project:** open **My projects**, press **New project** and answer what you can. It asks 7 questions and only the name is required. **Project definition** then counts the same 7; the 4 under **Optional questions** can wait.
4. **Add your ideas, issues and tasks** with **Quick add**, the button at the top of every project page.
5. **Open Needs you** in the project's menu to see what is waiting for your approval. Nothing counts until you approve it.
6. **Optional:** [connect Claude Code](#claude-code-integration-import-and-manage-from-your-computer) so it can read your approved plan.

The first time you open a project, a **Tips** line at the top names Search, the Tree, Table and Map views on Structure, and moving a component inside another. Press the **✕** to close it; your browser remembers that for this project, and if it cannot remember, the line comes back next time you open the planner. On a phone or tablet it does not mention keyboard keys.

With **Next step** switched on in **Settings → Experimental**, each project shows what to do next, with one button that takes you there. It shows once you have approved the project's description; until then the project already asks you to review it.

While you were away shows what Claude Code did since you last pressed Got it on this device; Recent activity shows the newest changes, whoever made them. To use it, switch on **While you were away** in **Settings → Experimental**; it is off until you do. It then appears at the top of the **Overview**, and starts counting from the first time you see it there.

## Start Kaiju

Choose one of three ways:

- **[Run it on your own computer](#run-it-on-your-own-computer):** needs only Node.js. Pick this if you are not sure.
- **[Run it with Docker](#run-it-with-docker):** if you use Docker; Kaiju then starts again whenever Docker does.
- **[Install it on a Proxmox server](#install-on-proxmox):** for a home server that other devices can open.

## Run it on your own computer

For Windows, macOS and Linux. Only this computer can open it. (To run it as a server for your home network, see [Install on Proxmox](#install-on-proxmox).)

1. **Install Node.js 24 or newer** from [nodejs.org](https://nodejs.org).
2. **Download Kaiju:** on [its GitHub page](https://github.com/Kalinewb/kaiju-planner) press **Code**, then **Download ZIP**, and unpack the file somewhere you will find it again.
3. **Open a terminal in the Kaiju folder** (the one that contains `package.json`):
   - **Windows:** open the folder, click the address bar, type `cmd` and press Enter.
   - **macOS:** open **Terminal**, type `cd ` (with the space), drag the folder into the window and press Enter.
   - **Linux:** right-click inside the folder and choose **Open in Terminal**.
4. Type this and press Enter:

   ```
   npm run local
   ```

   The first time, it downloads what it needs (this needs the internet and can take a few minutes) and asks you to choose a password of at least 12 characters. Nothing shows while you type it, not even dots: type it and press Enter.
5. Open the address it shows, usually `http://127.0.0.1:3210`, and log in with your password.

**To stop Kaiju**, press **Ctrl+C** in the terminal (**Control+C** on a Mac) or close the window. **To start it again**, do steps 3 to 5; it keeps your password and your projects. If something goes wrong, the terminal says what happened and what to do next. If Kaiju cannot start (for example it is already running), it says why; if it shows a `Details:` line or a details file, give that to whoever helps you. Forgot your password? Stop Kaiju, run `npm run set-password` in the same folder, then start it again. If another program is using your data (a copy being made, or a password command), Kaiju waits up to 5 seconds. If that is not enough, it says the planner is busy saving: wait a moment and try again.

**Your data** is in the `data` folder inside the Kaiju folder. Do not delete it.

**To update** without losing anything:

1. In Kaiju, open **Settings** and press **Export everything** (see [Backups](#backups) if your file is very large). Then stop Kaiju.
2. Download the new version and unpack it into a **new** folder. Do not delete the old folder yet.
3. Copy the `data` folder from the old Kaiju folder into the new one, **before** you start the new version.
4. Run `npm run local` in the new folder. Delete the old folder only after you have seen your projects. If it asks you to choose a password, it did not find your data: stop it and check step 3.

**A safety copy is made for you.** The first time a new version opens your data, it first copies your data file into `pre-update-copies/` in the data folder (`data/pre-update-copies/` here) and shows where. This happens however Kaiju is started (`npm run local`, `npm start`, `npm run set-password`, Docker or a Proxmox container), only once per version, and also when you put an older `kaiju.db` into a data folder Kaiju already uses. If it cannot make the copy, it does not start and says what to do. The copy holds your projects, settings and logins (not uploaded pictures), so keep it private. To go back to it, stop Kaiju, rename `data/kaiju.db` to `kaiju-before-going-back.db` (and move `kaiju.db-journal` out of `data`, if there is one), copy the file you want from `pre-update-copies` into `data`, name it `kaiju.db` and start Kaiju again; what you changed after that copy is not in it. Old copies, and any file ending in `.incomplete`, can be deleted; [Room on your planner](#room-on-your-planner) can do that for you from Settings, and keeps the newest ones.

## Run it with Docker

You need [Docker Desktop](https://www.docker.com/products/docker-desktop/) (Windows, macOS) or Docker Engine with Compose (Linux). Only this computer can open Kaiju. Its projects are separate from those of `npm run local`.

1. Start Docker. Download Kaiju and open a terminal in its folder (steps 2 and 3 above).
2. Start Kaiju. The first time needs the internet and can take a few minutes:

   ```
   docker compose up -d --build
   ```

3. Choose a password of at least 12 characters (nothing shows while you type it, not even dots: type it and press Enter):

   ```
   docker compose exec kaiju node server/cli.ts set-password
   ```

   If the login screen says no password has been set, run step 3, then press **I have chosen a password**.

4. Open `http://127.0.0.1:3210` and log in.

**To stop Kaiju:** `docker compose stop`. **To start it again:** `docker compose up -d`. Forgot your password? Do step 3 again. On Linux, if you see *permission denied*, put `sudo ` in front of the command. If you see *port is already allocated*, another program (often Kaiju started with `npm run local`) is using port 3210: stop it, then try again.

**Your data** is kept by Docker (in a volume called `kaiju_kaiju-data`), not in the Kaiju folder, and stays when you update. **Never run `docker compose down -v` and never delete that volume:** both erase your projects.

**To update:**

1. Copy your data out first. In the Kaiju folder, run these two commands:

   ```
   docker compose stop
   docker compose cp kaiju:/data ./kaiju-backup
   ```

   Use a name that does not exist yet each time (for example `kaiju-backup-2`). The copy holds your projects, pictures, logins and any AI key, so keep it private.
2. Download the new version and unpack it into a **new** folder. If you made a file called `.env` for an HTTPS proxy, copy it into the new folder.
3. In the new folder, run `docker compose up -d --build`. If that fails, run `docker compose up -d` in the old folder to start Kaiju again. Delete the old folder only after you have seen your projects, and move your `kaiju-backup` folder out of it first. Before the new version first opens your data, it also keeps a copy inside the volume, in `/data/pre-update-copies/`; `docker compose logs kaiju` shows its name.

**Phones and other computers:** do not change the port line in `compose.yaml` to open Kaiju to them. Behind Docker, a visitor from outside can look as if they are on your home network, so your password or access token could be accepted over an unprotected connection. Set up an HTTPS proxy instead: see [Using it on the internet](#using-it-on-the-internet-https--nginx) and, below it, [An HTTPS proxy with Docker](#an-https-proxy-with-docker).

## The one rule: no assumptions

- Nothing is invented. Empty fields say **"Not answered yet"**.
- Five kinds of information are never mixed: *You wrote this*, *Approved*, *AI suggestion*, *Needs clarification*, *Not decided*.
- A feature can only become Approved, Planned, In development, Testing or Completed after **you** approve it. Editing an approved feature keeps the approved version until you approve the change. Older approved versions are kept, and each shows its fields by name, with a component by its name and path (or a plain note that it was removed or is still loading), never an internal id. Approving a feature that is *On hold* approves its text but leaves it *On hold*; to resume it, choose another status in its **Status** picker. When there is nothing new to approve, the form of an approved record says *✓ Approved* with the date in place of the approve button.
- Completing a task, feature or phase always asks for your confirmation.
- Your original words for a feature are stored once and never rewritten.
- The Claude Code brief uses **approved text only**. Everything else is listed as context, and gaps go under "Questions Before Implementation". A brief says plainly when it is not complete. If a feature is marked **Rejected** or **On hold**, its brief (and the brief of each of its tasks) starts its questions by saying not to build it; a rejected feature's brief also leaves out what to build. To use it after all, change the feature's status, then make the brief again; a brief you saved earlier does not change. Anything not approved is marked as context. A brief's dependencies are what the feature **needs**, plus what **is related to** it; a feature that needs this one is not listed. An open decision is one of the brief's questions only when it is about that work: set its **Belongs to** to the same component as the feature. Open decisions for the whole project, or for a component that contains that one, are listed as context and do not block; decisions about other components are left out. To see a saved brief again, press **Open** next to it under *Saved briefs* on the feature's page: it shows the open questions it had when it was saved. A brief saved by an earlier version did not keep them, so it asks you to press **Regenerate** to check. With **Settings → Experimental → Brief as a page** switched on, the brief reads as a normal page with **Approve this brief** as the main button, and **Edit the text** shows the raw text so you can change it.
- Dates are never made up. Relationships are *Possible (not confirmed)* until you confirm them.

## What is in this version

Projects and guided project definition · **Structure: a tree of components** (for example project → module → screen / service, your own types, any depth) · Features with guided creation and future-feature planning · Tasks (Kanban) · Roadmap phases · Dependencies and impact check · Decisions · Documentation · Technical debt · Change history · Claude Code briefs (preview, edit, approve, copy, export) · Export/import · Light and dark theme, or follow your device, with status labels and the selected menu item readable in both.

**Optional Claude assistant** (off by default, see below). Everything else works without AI.

## Progress

The progress of a project or component is the number of its features marked *Completed* out of all its features that are not *Rejected* (for example "3 of 8 features done"); tasks and issues do not count, so the number of open issues is shown beside it for a project, and "No features yet" appears when there is nothing to count. A phase on the **Roadmap** follows the same rule for the features in it, and counts its tasks separately (for example "1 of 2 features done · 0 of 3 tasks done").

On the **Roadmap**, **↑** and **↓** on a phase's card move that phase up or down; hover over an arrow (or use a screen reader) to hear which phase it moves. Tap a task or document listed in a phase to open it. A phase's planned start and end show as dates, with *…* for the one you left empty.

The search box on **Decisions**, **Documentation** and **Technical debt** looks through titles and what you wrote. Type one or more words, in any order; capitals do not matter. The box only appears once the page has something to search, and when nothing matches it says so and offers **Clear search**. A page with nothing on it yet says what it is for and has an **Add** button right there (for example **Add decision**), the same as the one at the top.

## Structure: the parts of your software

A project is a **tree of components**. Each component has a type you choose (for example Module, Screen, Service, Library, Integration, Group, or your own) and can live inside another one, up to 12 levels deep (a component counts everything inside it when you move it, and the planner tells you if the new place is too deep). Features, tasks, roadmap phases, decisions, docs and debt can each belong to a component.

- **Sidebar:** the tree sits under *Structure*. The sidebar scrolls as one piece, so every link below the tree stays within reach on a phone and on a computer. Only the components that hold the one you have open are unfolded; tap ▸ to unfold another branch, and the open component stays in view. Pick a component and you see **only its own** records, in tabs: *Overview*, *Features*, *Issues*, *Design*, *Test checklists* and *Roadmap*, with *Tasks*, *Decisions*, *Documentation* and *Technical debt* behind *More*. On a phone or tablet the tabs carry on to a second line when they need to, so *More* is always in view. The rarely-needed project-wide pages are folded under *Whole project*.
- **Status:** each component's status (such as *In development* or *Testing*) is written beside its name in the tree on the Structure page; in the sidebar, hover over a name to see it.
- **On a phone:** each row in the tree keeps its ▸ / ▾ button at the left, and the status dot, type tag, name and counts sit in a block beside it. When a long name makes the row wrap, the second line starts under the dot, in line with the name, and not under the button.
- **Long names:** a component name with a very long word, such as a web address, wraps onto more lines inside its row and its card on the Structure page and on the component page, on a phone as on a computer. Nothing runs off the side of the screen.
- **Roll-up:** tick *Also show what is in the components inside this one* to see a component together with everything nested in it. Progress and counts on the Structure page include what is inside. On a component's Overview, if the component has no features of its own but the components inside it do, a line under the figures says how many, and points to that box so the page does not look as if a feature was lost.
- **Progress on a component page:** a component page shows how many features and open tasks it has, and one progress line under them, worded as on the Dashboard, for example "3 of 8 features done", with a bar. With no features it says "No features yet" in small text instead. Rejected features are left out.
- **Loading and long names:** if the Structure page cannot load, it says what happened and offers *Try again*. The *Map* shortens long names and long types so text stays inside its box (the version and the number of drafts stay in view); hover over a box to see the full name, type, status, version and drafts, or open the box. A project with no components shows one message to add the first one, in every view.
- **Safe moves:** a component cannot be placed inside itself or its own contents. Deleting one asks first and moves what was inside it to the top level. If other records use it, the warning lists each by what it is (for example *Issue: Key is stiff*), and says which components move to the top level. Nothing is deleted with it.
- **Claude Code import:** `parts` accept `type` and `parent` (by name, in any order), and phases, decisions and docs accept `part`.
- **One bad checklist or design page in an import:** if a checklist (a check that is empty or over 500 characters, more than 300 checks) or a design page (an element that is not valid) is refused, the whole import or preview stops and nothing is saved. The message names it, for example *Test checklist "Login" (qa[1])*, says why, and tells you to fix that item and send everything again.

## UI builder (the Design tab)

Every component has a **Design** tab for sketching its screens from ready-made pieces such as buttons, switches and lists (together, the UI kit).

- **If the pages cannot be loaded,** the message and **Try again** stay on screen while Kaiju keeps checking by itself; the pages appear as soon as a check succeeds.
- **Pages:** add as many as you need, rename, reorder, **duplicate** and delete them from the *Page* menu. Each saves by itself ("Saved ✓"), and switching to another page straight after a change keeps it. If a change cannot be saved, a message names the page: keep the tab open and press **Try again** (your browser also asks before you close the tab). A page with an unsaved change is not deleted until it is saved. A duplicated page, or one copied to another component, keeps its size, surface and sample values. The page itself does not scroll: the preview, the outline and the properties each scroll on their own. The outline's hint names the key for your device: hold **Cmd** and click on a Mac, **Ctrl** on other computers, or hold **Shift** and click to select a range. On a phone or tablet you tap one element at a time; selecting several needs a keyboard.
- **If-conditions:** any element can be shown only if an earlier element has a certain value or state: a switch, selector, dropdown, stepper, slider, level bar, number field, button, button row, tabs, side navigation, pick-several list, section header, disclosure, progress ring or page state switch (for example, "Adaptive noise level" only when "Listening mode" is "Adaptive"). Two conditions can be joined with *and* or *or*. Hidden elements are dimmed so you can still edit them, or hidden completely with *Preview as user*. The spec says "Shown only if…".
- **Elements:** the kit's own (page header with back and close, section header, row, switch, selector, stepper, dropdown, text field, button, tip, notice, toast, confirm sheet, empty state, progress ring, and a level bar that is not in a kit release yet), plus elements the kit lacks, such as a slider, card, text block, status line, chart, key binding, widget row and *Custom element*. A number field maps to the kit's stepper, and tabs to its segmented control. The catalog follows the kit's real properties (for example a row's second line, value and badge, the four button kinds, the three notice tones). Controls sit in a row the way the kit does it, and the spec says so (for example `URow + USwitch`). The gaps were checked by reading the QML of the notch, Face ID, Profiles and eGPU. Elements have the properties that component really has. Icons are Nerd Font glyphs: pick one from the set or paste any other. A key binding's *Clash message*, if you fill it in, shows under its keys.
- **Preview:** a mock-up in the kit's style, in *Hosted black*, *Notch* (the default), *Translucent* or *Light*. Switches, selectors, steppers and sliders respond so you can feel the layout. Click an element to edit it.
- **Gaps in the kit:** the kit has no slider yet. You can still use one (and a *Custom element*): the *+ Add element* list shows only their plain names (under *More elements*), and the design is flagged **NOT IN KIT** for Claude Code and listed under "Missing from the UI kit", and **Track as an issue** files an issue against the UI kit component.
- **Size, buttons, navigation:** *Size* sets the panel width (saved per page). *Buttons* puts two or more buttons side by side. A button (or row) can **open another page**; the preview follows it and shows a *Back* button. Double-click a page tab to rename it, press Enter to save.
- **Sample values:** in the *Size* menu, type values for the `{placeholders}` in your text, for example `count=3, name=Sam`.
- **Spec for Claude Code:** *Copy for Claude Code* or *Download as a file* gives a written spec per page: its surface and size (if you set them), your sample values, and for each element the kit component, properties, keys and icon names. The downloaded file is in your browser's downloads, named after the component, in any language. A button that opens another page is described by that page's name; if that page was deleted, or was not copied along with the page, the spec says the linked page no longer exists instead of showing an id. Claude Code can read it with `kaiju_get_design`, and can draw pages itself with `kaiju_add_item` (kind `page`).
- **Changes made somewhere else:** an open Design tab looks for changes every few seconds, and when you come back to it. If Claude Code or another tab changed a page and you have nothing unsaved, you see the newer version, with a short message. If your latest change would write over theirs, it is not saved and a message says so: keep the tab open and press **Save mine as a copy**. Your version becomes a new page ending in *(my version)*, and the other version stays as it is. Delete the one you do not need. The same button keeps your version if the page was deleted somewhere else. If the page you have open is deleted somewhere else and you have nothing unsaved, a short message names it and another page is shown. You can restore the deleted page from the **Trash**.
- **A page that cannot be read:** if a page's design cannot be read (for example, it came from an import file made by a newer version), a message says so and nothing is changed. Update the planner, then reload the page. Until then the design cannot be edited or copied, and the written spec says that this page could not be read. You can still delete the page or open the other ones.
- **Messages:** the UI builder's short messages appear in the bottom left corner, like in the rest of Kaiju. A message that something did not work stays until you close it with **×**, try again, or leave the Design tab. The notices with **Try again** and **Save mine as a copy** stay beside the page.

## Issues and comments

- **Issues** (sidebar, with an open count; also a tab on every component): report what is wrong, how to see it, what you expected, how bad it is, and a **suggested fix**. Each issue points at a component and optionally a feature. If you pick a feature and no component, saving puts the issue under the feature's component, so it shows in that component's *Issues* tab; a component you pick yourself is kept. Use **Report an issue** on a component or feature page and the place is filled in for you. On a phone the state tabs, the severity filter and the search box each fill the width of the page, and every issue shows its title on a line of its own with the severity, kind and status underneath. The state buttons (*Open*, *Needs retest*, *Closed*, *All*) are plain toggle buttons in one labelled group: Tab to a button and press Enter or Space; a screen reader says which one is pressed. A comment count is read out as words, for example "2 comments".
- **Priority:** issues and technical debt items have a **Priority** of their own (Not set, Low, Medium, High or Critical) with a short **Why this priority?** line. Open the item, choose a priority, write why if you like, and press **Save**. It says how soon you want it dealt with; **How bad is it?** stays as it was, and the other way round. Items you already had read *Not set*. You can also ask Claude Code to set it with a reason. Its choice needs no approval, and a priority or reason you chose yourself is not replaced by a drafts or manager token.
- **A feature's tasks:** on a feature's page, tap a name under **Tasks** (or Tab to it and press Enter) to open the task on the **Tasks** board, where you can read it and change its status. Press your browser's Back button to return to the feature. If you have typed something that is not saved, it asks first. If a task cannot be added, the **Tasks** box says which one and why; the name stays typed, so you can press **Add** again.
- **Comments** on any item, with the author shown (You or Claude Code). While comments (or a feature's tasks, relationships and roadmap) load, the page says *Loading*; if they cannot be loaded it says so with a *Try again* button, and never claims there are none. **Delete** asks first; the comment moves to the **Trash**, with an *Undo* right after.
- **When the list is empty,** it says why. If your search or severity matches nothing, it says *No issues match these filters*: press **Clear filters** to see everything in the tab again. If the tab itself has nothing, it says so and how many issues the other tabs hold. An issue without a severity is listed as *No severity*.
- **Claude can read them on request.** Claude Code tools: `kaiju_list_issues` (each row also gives the ids of its component and feature, `part_id` and `feature_id`, empty when it has none; filter by open / needs retest / closed, severity, component, with "include everything inside"; capitals and spaces do not matter, so "Needs retest" works, and a mistyped status or severity is answered with the values you can use instead of a wrong list; add `brief` for short rows without the long problem and fix text (read one issue in full with `kaiju_get_issue`), and `limit` to get only the first few rows, so a project with hundreds of issues still fits in one answer), `kaiju_get_issue`, and `kaiju_issues_brief`, a ready-to-act-on Markdown work list. In the app, **Copy for Claude Code** at the top of the Issues page copies exactly the issues listed on screen (the tab, component, severity and search you chose) as one text to paste into Claude Code yourself; the same button inside one issue copies just that issue. The "Which version were you using?" box is optional: type a version number or whatever you know.
- **Claude can report and suggest.** It can add issues it finds and fill an empty *Suggested fix*, always labelled *AI suggestion* and never overwriting your text. The issue list leaves these labels out to stay easy to scan: open an issue to see which text is an *AI suggestion*, shown by a dashed outline around the field. With a *manager* token it can comment, set *In progress* and *Fixed (needs retest)* with the commit as its reason.
- **A new task, decision, debt item, roadmap phase or component can start with its status.** With a *manager*, *admin* or *full* token, Claude can add it and set its status in one step (for example a task as *Planned*), and gives the reason. With a *drafts* token the item is still added and Claude is told its status was not changed, because that token may not change statuses. A status the kind does not have is refused and nothing is added. A feature always starts as *Proposed*.
- **Checking a fix:** an issue marked *Fixed (needs retest)* is not checked yet, and nothing else waits on it. If you have tried the fix, open the issue and set its status to *Verified* if it works now, or back to *Open* if it does not. An AI helper needs an *admin* or *full* token to set *Verified*; a *manager* token can set it back to *Open*, with its reason. *Verified* and *Won't fix* are refused for *drafts* and *manager* tokens.

## Delete, undo and restore

Every delete takes a **snapshot** first (the item, everything inside it, comments, history and links). An *Undo* toast appears right away and stays while you point at it or Tab into it; deleting a whole project on **Project definition** takes you back to your projects with it still on screen. The **Trash** page lists everything with a *Restore* button. Pressing it greys the button (*Restoring…*) so a second tap does nothing, and a short message names what came back, for example *Restored "Gift cards".* If a relationship or a "belongs to" choice can only return after another deleted item is restored, the message also says so and names that item, for example *Still waiting: Its relationship with the feature "Login" comes back once that is restored.* Restore that item too and the connection is made. If it cannot be restored (for example because the item is already back), the page says why and the button works again. **Delete for good** (one item) and **Empty trash** (everything) cannot be undone, so both ask first; **Cancel** keeps everything. If a delete does not work, the page says why and what to do next. Claude Code with a *manager* token can delete too (never projects, a reason is required), and you can restore whatever it removed. An *admin* or *full* token can also delete whole projects and empty the trash, like you.

**If a delete does not work.** When a delete fails (for example the connection dropped), the question closes and a red message above the buttons says the item was not deleted and why. What you typed is still there. Press **Delete** again to try. Pressing it twice quickly sends only one delete. If the item was already deleted somewhere else, the message says so and points to the **Trash**.

**Marking something completed.** Wherever you set a status to *Completed* (a card on the **Tasks** board, picked or dragged, a phase on the **Roadmap**, or an item's own **Status** picker), Kaiju asks the same question first: *Mark as completed?* Press **Yes, it is completed** to go ahead, or **Cancel** to leave it as it was.

**Undo a move or a status change.** After you move a component (by dragging or with *Move*), move a roadmap phase up or down, or change a status, a message with **Undo** appears for 10 seconds. Press it to put things back as they were. It follows the same rules as the change itself: if your planner refuses, or the item was moved or changed again since, nothing is changed and a message says why. If the connection drops, the message has a **Try again** button. A side panel that is open keeps the keyboard inside it, so close the panel to reach **Undo** with **Tab**.

If two deleted items belong together (a task and its feature, a feature and its component, or two related items), restore them in either order: the connection comes back once both are restored. Until then the first one shows without it. If you have since chosen something else in that field (or chosen and then cleared it), your choice is kept, and a component is never moved inside itself. **Delete for good** on one of the two means the connection cannot come back. Connections already lost by restoring in the other order before this was added may need to be set again.

A link to one record (from Search, Needs you or the Change history) opens it on **Tasks**, **Decisions**, **Documentation**, **Technical debt** and **Issues**. If the record is not in the list, the page first says *Looking for that…* while it reads the list again. If the list cannot be read, it says so with a **Try again** button and does not blame the Trash. Only when the list was read and the record is not in it does it say the record is not here any more and may be in the **Trash**.

Removing a single **comment** or **relationship** (*Remove* on the Dependencies page) also puts it in the Trash, named in plain words, for example *"Looks good" by you on "Login"* marked *Comment*, or *"Search" needs "Login"* marked *Relationship*, with *Undo* right after. It comes back only to the item it belonged to: if that item (or, for a relationship, either end) is in the Trash too, the Trash says so; restore that first. Comments and relationships removed before this was added were not kept, so they cannot be restored. A long removed comment is cut short in the Trash; press **Show the whole comment** under it to read all of it before you restore it.

On the **Roadmap**, **✕** beside a feature takes it out of that phase (the feature itself stays). *Undo* puts it back, and so does *Restore* on the Trash page. If confirming or removing a relationship, or marking a phase as completed, does not work (for example on a weak phone connection), the page says what failed: check your connection, then try again. While a button on the Roadmap or Dependencies page is being sent, it is greyed out, so tapping twice does the change once; your next change there takes an old message away.

A change of order (moving a roadmap phase or a design page) is saved completely or not at all. If a move does not work, a message names the phase or page and says what to do, and the list is read again so that you see the order your planner has. On a weak connection, check your connection, then try again. If something in that list was deleted elsewhere in the meantime, for example in another tab or by Claude Code, the order stays as it was: reload the page and try again.

Moving a phase on a component's roadmap swaps it with the neighbour shown there and leaves other phases where they were.

Deleting a project also keeps its **Planning assistant** chat: restore the project and the conversation is back. Emptying the trash removes it for good. Projects deleted before this was added come back without their chat.

## Adding things fast, Test checklists and Screenshots

- **Quick add:** one line adds an idea, an issue or a task, inline on lists or from the *Quick add* dialog in the top bar (on a phone: the **＋** button there, also in the menu); with [Paste a list](#paste-a-list) switched on, a pasted list adds one per line. Tasks can go on any feature. If Claude Code (with an access token) tries to add a task that is still open under the same feature with the same name, nothing is added and it is told the task already exists and which one; you can add that task yourself, and a finished or deleted one does not count. When you open the dialog from a component's page, *Where does it belong?* already names that component, and you can pick another (a title you left unsaved keeps its earlier choice). After you add an issue or a task, press **Open** in the message that appears to open that issue or task. With the keyboard, Tab to *Idea*, *Issue* or *Task* and use the arrow keys (or Home and End) to change what you add. In the dialog, the add button waits while it saves, so pressing twice adds one item. If the list of components cannot be loaded, a message says so and offers *Try again*; you can still add to the whole project.
- **Jot down an idea:** choose **Idea** in *Quick add* (it is already chosen on the Features page), type a few words and press **+ Add idea** (**Add idea** in the dialog). It is saved as a new feature with the status *Idea*, so it is not counted as an open issue. Press **Open** in the message that appears to add more detail. Use **Issue** only when something is wrong: the *What kind of problem?* list in **Report an issue** no longer offers *Idea* (an issue that already has that kind keeps it, and Claude Code can still send it).
- **Describe it step by step:** if you would rather be asked questions, open **Features** (in a project or on a component) and press **Describe it step by step** beside the one-line box. It asks one thing at a time; at the end you approve the feature or keep it as an idea. If the idea is changed somewhere else while you answer, nothing is saved or approved over it: the page shows what is new, and what you had typed and not saved stays. Read it, then press the button again.
- **Test checklists** (sidebar, and a tab on every component): checklists per component or feature. Open one and mark each check pass, fail or skip. Search and Change history call it a *Test checklist* too, the same name you see here.
  - **Start one** from acceptance criteria, a design page or issues that need a retest. If you leave the name empty, it is called *Test checklist*, followed by the feature or component if you chose one.
  - **Long checks** are shown in full: the text runs onto more lines, and the result buttons move below it when there is not room beside it. Click or tap the text to change it. To add checks, type in the box at the bottom and press **Enter**, or paste several lines at once.
  - **Keyboard:** press **Tab** to reach a check’s result, then use the arrow keys. **→** or **↓** picks the next one, **←** or **↑** the one before, going round from the last to the first. The new result saves like a click.
  - **The list of checklists:** each checklist says its results in words, such as “2 passed, 1 failed, 1 skipped, 3 not tested, of 7 checks”, or “No checks added yet”. Its progress bar says the same to a screen reader.
  - **Run history:** each past run reads in words, such as “3 passed, 1 failed, 2 skipped, of 6 checks”.
  - **Report a failure:** press *Report issue*. The button reads *Creating issue…* while it works. You can keep testing; *Issue created* is then added to that check’s note.
  - **Very long lines become several checks:** when a starting point has a line over 500 characters (a long acceptance paragraph, say), it is split at spaces into several checks, with every word kept. A check you type yourself must still fit in 500 characters.
  - **If an issue or a new checklist cannot be created,** a message says what happened and what to do: check your connection, or fix what the planner names, then press *Report issue* or *Create checklist* again. The check, its notes and what you typed on the form stay as they were.
  - **Remove a check** with **×**. A message says *Check removed.* and **Undo** brings it back in the same place, with its result and note.
  - **Saving:** changes to a checklist save by themselves ("Saved ✓"), also when you open another page straight away.
  - **If a change cannot be saved,** a message names the checklist. Keep the tab open and press **Try again**. Your browser also asks before you close the tab.
  - **If you close or put away Kaiju before the planner has a change** (a phone or installed app does not always ask, and a very large checklist takes longer to send), the change is held on that device until the planner answers. If it never arrived, it is sent the next time you open Kaiju there; if it did, nothing more happens. Either way the copy is then removed. If the checklist was changed or deleted meanwhile so that the two cannot be joined, a message says so and offers **Save as a new checklist**. Logging out removes anything still held.
  - **Save a run:** press **Save this run**, or **Save and start a new run** to also clear the results. The button reads *Saving…* until the planner answers, and both buttons are off until then, so a second press cannot keep the same run twice. If you open another checklist and come back while a new run is still being saved, its checks cannot be changed until the run is saved, so the old results are not saved over the reset. If the run cannot be saved, the checks keep their results and a message says why.
  - **If saving a run, or choosing a component or feature, fails,** a message under the buttons says so and what to do next. A run that could not be saved does not reset your checks.
  - **If your components or features cannot be loaded** when you open the page, it says which and shows **Try again** instead of the checklists. A checklist is never shown with a component or feature it does not have.
  - **Changes made elsewhere** (Claude Code, another tab): an open checklist looks for them every few seconds and when you come back to the tab.
  - With nothing unsaved, it shows the newer checks, and a short message says so.
  - If you ticked or typed something at the same time, your change and the newer checks are put together, so checks Claude added are never lost. The message says that too.
  - Saving a run onto a checklist that changed meanwhile asks you to look at the newer checks first and press the button again.
  - **If the checklist was deleted elsewhere,** what you typed stays on screen with a message. Press **Save as a new checklist** to keep it, or restore the original from the **Trash**.
- **Screenshots** (sidebar): upload, paste or drop real screenshots next to the planned design and compare them. On a phone or tablet, the page tells you to tap **Add pictures** and choose photos or files; on a computer it also mentions pasting (⌘V on a Mac, Ctrl+V elsewhere) and dropping. A picture's "Taken" date is shown in your own language and date style. Each picture can be up to 10 MB; if one is larger, save it as JPEG or make it smaller and add it again. If one picture in a batch fails to upload, the others are still added, and a message says how many went in, names the ones that did not, and tells you to add those again. You can also ask Claude Code to add picture files from your computer; their names may contain any characters, such as emoji or the ones macOS puts in screenshot names.
- **Keeping your place on Needs you:** with the keyboard, after *Approve* or **✕ No** (on one draft or on the ticked ones) you stay in the list. While it works, the keyboard stays on that draft's row and a screen reader hears what is happening. If it works, the keyboard moves to the tick box of the next draft (the one before when it was the last, or the page heading when none is left). If it fails, it goes back to the button you pressed, and the problem is read out. If you move somewhere else meanwhile, it stays where you put it.
- **Approving what you read:** if the text changed somewhere else (for example by Claude Code) after it was shown to you, *Approve* approves nothing and asks you to read the newer text, then press *Approve* again. On **Needs you**, *Approve* and *Approve selected* leave out only the items that changed, name them and refresh the list; the others are approved. Open a named item to read it, tick it again if you were approving several, then approve it. **✕ No** and *Say no to selected* work the same way: a changed item is left as it is (not rejected, not put in the Trash, and its edit not turned down), it is named, and it opens to show the newer text. Read it, then press **✕ No** again if you still do not want it.
- **Where a row on Needs you is:** under each name, a draft shows the component it belongs to. A component's row shows the component it is inside, and nothing for a top-level one, so it never repeats its own name.
- **Coming back to Needs you:** when you switch back to this window or tab, the list, the component names, the open drafts and the count in the menu are read again by themselves, with nothing hidden while it loads; if a draft you had ticked changed while you were away, it is unticked and named, so you never approve text you have not read.
- **Confirmation:** after you press *Save*, *Create* or *Approve* on a record, a short message in the bottom left corner says it worked (for example "Saved."). It disappears after a few seconds. If something goes wrong, the form shows what happened instead. An error message in that corner stays until you close it with **×**, unless it is one of the few that close after a longer time. No message closes while your pointer or keyboard is on it. On a tablet or computer, messages stay over the menu on the left, so they never cover *Save*, *Approve* or anything else on the page. If several pile up there, scroll the pile or close them with **×**.
- **Skip to content:** if you use the keyboard, press **Tab** once on any page and a *Skip to content* button appears in the top left corner. Press **Enter** to jump past the menu to the page itself, instead of tabbing through every menu link.
- **Change history** (sidebar of a project, under **More**): what changed, grouped by day (*Today*, *Yesterday*, then the date), with who did it and the time. Type in the search box to find a name, a person or a day, or pick one kind of change, such as *Approved* or *Restored*; **Show everything** clears both. Tap an underlined entry to open its item (a roadmap phase, screen page, QA checklist or screenshot opens the page it is on). Entries about deleted items and relationships have no link. The page lists the 200 newest changes. The Overview, Dashboard and history lists load without the old and new copies of each record, so they stay quick after you import large documents; nothing is removed from your planner or its export. (A script that reads these addresses still gets the copies unless it adds `changes=0`.) Claude Code can ask what changed after a time with `kaiju_changes_since`, which reads the same history (see [docs/claude-code.md](docs/claude-code.md)); a script can add `?since=2026-11-30T22:40:00Z` to a project's history address to get only the newer changes, oldest first. Under **Recent activity** on the Overview, the AI team reports received on one day show as one line, so they do not push your own changes out.
- **Project Dashboard:** the line under the progress bar counts components, features and tasks; tap the feature count or the *still an idea* count to open the project's Features page (the links are at least 44 px tall on touch screens). **Work in progress** lists work under way (tap a feature or task name to open it), **Upcoming milestones** shows unfinished roadmap phases that have a planned end date, first any marked *past its planned end*, then the rest soonest first (tap a phase name to open that phase), and **Recent activity** says in plain words what changed last. Recent activity, here and on the Overview, leaves out new records that Claude or an access token only added, and looks further back so your own older changes still show; what Claude completed, changed the status of, approved or deleted stays. If there is nothing else, it says so. **Change history** still lists everything. The page shows *Loading…* until all of it has arrived; if it cannot load, it says what happened and offers *Try again*.
- **Live lists:** every change refreshes all lists and counts. *Approved* (outlined) and *Completed* (solid with a tick) look different, so approved work no longer looks done.

*Earlier versions:* Test checklists used to be called *QA*, and its address still ends in `/qa`, so old links and bookmarks work. Screenshots used to be called *Looks*: old links and bookmarks still open it, and checklists made earlier may still use the old name. The separate questions for planning a later feature no longer have a button: saved links and bookmarks ending in `/features/future` still open them.

## Keeping it clear

- **Which project you are in:** on narrow screens, such as a phone or a small tablet, the project’s name is at the top. Tap it to open the project’s Dashboard.
- **The whole project:** in a component box or list, this means a record belongs to no single component.
- **Switches look the same everywhere:** in every switch (such as *What to add*, the Issues tabs or *Tree / Table / Map*), the chosen option is shown in the accent colour in light and dark.
- **Light or dark:** Kaiju starts with your device's look, and follows it if your device switches while Kaiju is open. Press **Light** or **Dark** to choose one yourself; Kaiju then keeps your choice on that device.
  - The empty part of every progress bar (Overview, project cards, Dashboard, Roadmap phases) is a clearly visible grey in both light and dark, so you can see how much is left.
  - A button that cannot be pressed yet (for example *Send* before you have typed anything) keeps a readable label in light and dark. It is drawn grey with a dashed outline and shows a "not allowed" pointer, so you can tell it is switched off.
  - In dark, tick boxes and round choice buttons are drawn dark with a visible border, and are filled only when ticked. Light is unchanged.
  - Scroll bars follow the same choice: in dark they are dark (no white strip down the sidebar), in light they are light.
- **Needs you** (sidebar, with a count): everything waiting for your call. Open it, read each item, then decide.
  - **Decisions and questions** are at the top. A project’s Dashboard shows the same list and count in its **Decisions and questions** card.
    - It holds undecided or proposed decisions, features that need clarification or your review, and anything marked as unclear or undecided.
    - Tap a name there to open it, or **Open Needs you** for the rest.
  - **Open a record:** tap a decision or question, or **Open** beside a draft. You get that record itself, not only the list it is in.
    - This holds for roadmap phases, test checklists, screenshots and screen pages too, also from Search and the Change history.
    - A screen page that belongs to no component has no page of its own, so it opens the Dashboard.
  - **Drafts:** below, if there is anything to approve, every unapproved draft, grouped by type, with tick boxes and **Approve selected**.
    - Each type shows 10 drafts at first; press **Show more** for the next 10.
    - Search and the filters look through all drafts. On a phone each takes the full width, and a long component name that is cut off shows in full when you open the list.
    - When there are no drafts, none of this is shown: no list, search or approve buttons.
    - A decision marked *Rejected* or *Superseded* is not listed, so approving several at once cannot bring it back. If you want it after all, open the decision and press **Approve** there.
  - **Kinds that need no approval:** only projects, components, features, decisions and implementation briefs can be approved. If Claude Code (or anything else) asks to approve a task, issue, documentation page or another kind, the answer says that kind needs no approval and lists the kinds that do; in a bulk approval that item is skipped with the same words. An implementation brief is approved on its own page, not with *Approve selected*.
  - **Ticking:** nothing is ticked by default, and decisions without a chosen solution are never bulk-approved. Only you, or an *admin* or *full* token (not drafts or manager), can use **Approve selected**.
    - Tick drafts to approve or say no to several at once. While something is ticked, the bar with the buttons stays at the bottom of the screen; with nothing ticked it sits below the last group.
    - The tick box beside a type selects only the drafts shown.
    - If something you ticked goes out of sight (for example after a search), the bar at the bottom and the question before approving say how many.
  - **Reading before you decide:** tap a draft’s name to read its details. On a phone each name gets a line of its own, with its status and buttons below.
    - A component is shown by its name, never by an internal code, and one that is gone says *a component that was removed (see the Trash)*.
    - Details are read again each time you open a draft and each time the list refreshes (for example after you approve something), so changes made in the meantime show up.
  - **✕ No:** under each type’s heading, a line says what it does, so you do not need to hover. Undo is offered either way.
    - A feature is marked Rejected and kept; the rest goes to the Trash.
    - **Say no to selected** asks first and says what will happen to each kind of item ticked.
    - While an approval or a no is being sent, the button you pressed says **Approving…** or **Saying no…**. The buttons for those drafts cannot be pressed again until it has finished.
  - **If No does not work:** a message names what was left as it was and what to do. If the planner could not be reached or had a problem, check your connection and press **✕ No** again. If the planner refused (for example, other items still use that one), it says why, so change that first.
  - **Undo:** after you say no, press **Undo** to bring it all back (a feature gets its earlier status again, also *Completed*). A short message confirms it.
  - **Edited since it was approved:** something you approved and then changed is marked this way. For it, **✕ No** turns down only the change.
    - The approved version comes back and its status stays the same (a feature in development stays in development). It is never marked Rejected or put in the Trash.
    - The text you turned down is kept on its page under **Edits you turned down** (for a feature, with its approved versions), so you can copy it back later. It stays readable there: each field is shown with its name, and a component by its name too.
    - **Undo** puts the change back straight away, unless it was changed again since.
    - Only you, or an *admin* or *full* token, can turn down a change.
  - **If Undo cannot bring something back** (for example, the connection dropped), a message names it and says what to do:
    - restore it from the **Trash**;
    - for a feature, open it in **Features** and change its status back from *Rejected*;
    - for a turned-down edit, open it and copy the text back from **Edits you turned down**.
  - **If something cannot be loaded:**
    - A draft’s details: a message says so, and **Try again** asks once more. Any text read earlier stays below the message and may be out of date, so wait until it loads before you approve.
    - A deleted draft: the message says it may be in the Trash.
    - The list itself: a red message at the top says what you see may be out of date, with **Try again**.
    - Component names: another message says so. Some items may not show their component and the **Component** filter may be missing some, but a code is never shown in its place; **Try again** asks once more.
  - **Fixes to retest** come last: issues marked *Fixed (needs retest)*, included in the sidebar count. They are not checked yet, and nothing else waits on them.
    - To check one, tap it to open it and try again what went wrong.
    - Anyone who has tried it can set its status to *Verified* if it works now, or back to *Open* if it does not (an AI helper needs an *admin* or *full* token for *Verified*).
  - The Overview and My projects pages likewise show how many features are waiting for your OK only when at least one is. A project's card also says when its **Project definition** needs your OK (new, or edited since you approved it); you approve it in that project's **Needs you**, which counts it too.
- **Structure has three views:** *Tree* (status dot and status in words, version, install state, "N drafts", and, when a component with a version or install state was last checked over 30 days ago or never, the words "version and install info may be out of date"; every row has one **Actions** button holding *+ Inside*, *Edit* and *Move*; it opens by tap, click or Enter, closes with Escape, after a choice or when you tap elsewhere, and never needs hovering. To move a component, drag its row onto another, or choose *Move* in the row's Actions, pick where it should live and press *Move* again; this works with a keyboard and on a phone), *Table* (the overview: version, install state, repo link, how old that info is, counts, progress; filter by type or stale; on a phone each component is a card with its name, then a label and value for every column, so nothing scrolls sideways; on a computer every row stays one line tall, a very long name is cut with “…” and hover shows the whole name), and *Map* (boxes and lines, with dashed arcs for *Possible (not confirmed)* relationships between components).
- **Plugin facts are real fields:** version, install state, repository link, branch or commit, and a "last checked" date.
- **Side panels:** when you add or edit a task, phase, decision, document, technical debt item, component or issue, it opens in a panel beside the list. Press *Save* or *Create* before you close it: closing does not save.
  - **Close it** with *Close*, the Escape key, a click outside it, or the **Back** button of your phone or browser.
  - If a question such as *Delete?* is showing, Escape or Back answers it with *Cancel* and the panel stays open.
  - **Back** closes whichever of a side panel, a question or Search is on top, and leaves you on the same page. Press it again to go to the page before. If something you typed in the panel is not saved, Back asks first, as *Close* does. If you opened Kaiju straight onto this page, there is no page before it and Back may leave Kaiju.
  - When two windows are open, the one you can see on top is the one that has the keyboard. For example, press Ctrl+K (⌘K on a Mac) over a *Delete?* question and Tab, Enter and Escape work in Search until you close it, and then the question has them again.
  - **Search** has a **Close** button beside its box, so a phone can leave it without the Escape key. Escape and a tap outside still close it. With a keyboard, Tab moves from the box to **Close** and back.
  - When one question leads straight to another, closing the last one puts the keyboard back on the button you started from.
  - Search, *Quick add* and *Copy by hand* work the same way: Tab stays inside them, and closing puts the keyboard back on the button that opened them.
  - Escape closes those three wherever you are in them, unless a question is showing over them, which gets the key first.
- **Phase and feature of a task or document:** the panel shows the **Roadmap phase** (and, for a task, the **Related feature**) already chosen, and you can change it or pick *None*. A task is offered approved features only; if it already points to one that is not approved, that one stays listed as, for example, *Dark mode (not approved)*.
- **Keyboard:** The focused control always shows the same coloured outline. Tab stays inside an open question, panel or picture (the picture opens on its Title box) (Shift+Tab goes back) and inside the open phone menu, and closing a question puts you back where you were, also after changing a status and answering the questions that follow. If that button is gone or switched off by then, the keyboard moves to the open panel, or to the page itself, so Tab carries on from there. Links that look like buttons, such as *New project*, take one press of Tab, and Enter opens them. In the guided *New project* and *New feature* questions, Enter in a one-line box such as the name does what **Next** does; in a bigger box it starts a new line. While a project, feature, task or brief is being saved, the button waits, so pressing twice adds one.
- **Which step you are on:** on the *New feature* and *Future feature* questions, a screen reader announces the bar above the question as a progress bar and says "Step 3 of 7" and so on, matching the "Step 3 of 7" written on screen. Nothing looks different.
- **Unsaved changes:** if you changed something in a form, or typed a comment you have not added, Kaiju asks *Discard unsaved changes?* before you leave. Choose *Keep editing* (or press Escape) to stay, then save.
  - **It asks** before you close the panel, open another page, press the browser's Back button, press *Show the newer version* or log out. Nothing is asked when nothing you typed would be lost.
  - **Changing the status** inside an edit panel saves the new status at once. The panel stays open, and anything you typed (also a comment) stays there, not saved yet, until you press *Save* or *Add comment*.
  - *Discard changes* goes on without them and empties those forms. So when you move to another component, its *Quick add*, new checklist or task box starts empty and adds to the component you are on.
  - **Closing or reloading the browser tab** brings up the browser's own warning (iPhones and iPads do not show one).
  - **On *New project*,** the question names a button that is on the screen: *Save and finish later* on the middle questions, *Next* on the first one (then *Save and finish later* on the next), and *Finish and review* on the last. It does not mention comments there.
  - **A comment typed but not added:** if you press *Save* or *Approve*, Kaiju asks first. Choose *Keep editing*, press *Add comment*, then save or approve.
  - **What it covers:** the add and edit forms for records and their comments, the guided *New project* and *New feature* questions, *Quick add*, new task boxes, a brief you edited, a picture's details, the Planning assistant's message, and a new QA checklist or check you are typing (switching to another checklist asks too).
  - **If the record was changed somewhere else** (for example by Claude Code), an open record form keeps what you typed when Kaiju reads the record again.
    - If you and the other change touched the same field, a note names it, and you choose between *Save* (yours wins) and *Show the newer version*.
    - Kaiju reads records again when you change something in the app, such as adding a comment. Even before that, *Save* sends only the fields and *unclear* marks you changed, so newer text in the others is kept. A field you changed too is replaced by yours.
  - **If a record was deleted elsewhere,** your text stays so you can copy it. A yellow note at the top says *This … was deleted somewhere else*. Restore it from the **Trash**, and the note goes away and you can save.
    - This works on a feature page, a project page, a component page (also its *Edit* panel), and in the side panel of a task, phase, issue, decision, documentation page or technical debt item.
  - **A QA check that cannot be saved** (for example an empty one) stays on screen with the reason. Until it is saved, that checklist cannot be deleted and its run cannot be saved.
  - **If your login runs out,** text you had not saved is still lost.
- **If Log out does not work** (for example, the planner cannot be reached), a message says you are still logged in. You stay on the same page and what you typed is still there. Check your connection, then press *Log out* again.
- **Easy to tap:** on phones, tablets and other touch screens, buttons, menu links and form fields grow to finger size. So do small icon buttons (a test checklist check's result, note, move and remove buttons, the arrows that open the component tree, and the design outline's move arrows) and links that stand on their own, such as *Open* or *See all*. Links inside a sentence stay as ordinary text. In the UI builder, the icon choices, page tabs, size choices, preview look tabs, element list and outline rows are finger sized too; the drawn preview keeps its own sizes. On a narrow screen the buttons of a check in a test checklist move below its text. There, each check's text has a box around it, so you can see you can tap it to change it; with a keyboard, the box shows on the text you have reached. With a mouse the layout stays compact, and resting the pointer on a check's move or remove button, or on an outline arrow, shows what it does.
- **Browser tabs:** each tab is named after its page, for example *Needs you · My app · Kaiju Planner*, with the component or feature name where there is one, so open tabs, bookmarks and history are easy to tell apart.
- **Long names are readable:** names in the sidebar, Features, Screenshots, search results, the Roadmap and the Design tab's outline run onto more lines instead of being cut off, on phones too. The sidebar shows the project name as you typed it.
- **Search everything** with Ctrl+K (⌘K on a Mac), or the Search button, across every project and record type: components, features, decisions, issues and projects. Type, then tap a result. On a phone or tablet the box and its hint say to tap a result and name no keys. What you type starts at the same distance from the edge as the hint and the results under it, on a phone and on a computer.
  - **Keyboard:** choose a result with the arrow keys and press Enter. The list scrolls to keep your choice in view, and screen readers read it out.
  - **Opening:** an issue, task, decision, document or technical debt item opens in its panel, a feature or component opens on its own page, and a project opens on its dashboard.
  - **Waiting:** while it looks, Search says *Searching…* and Enter does nothing, so it never opens a match for what you typed before. Wait for the new results, then press Enter.
  - **No match:** *Nothing found.* means it finished without one.
  - If it says *Search is not working right now*, check your connection, then change what you typed to try again.
  - If a panel with unsaved changes is already open, Kaiju asks *Discard unsaved changes?* first.
  - **What it looks through:** names, the text you wrote in a record's visible fields, a checklist's checks and notes, and the words on a screen page's elements.
  - **Several words** can be in any order (for example *printer receipt* finds *Receipt printer*). It shows records that have every word, even in different places of the record.
  - It ignores capital letters, never matches field names, ids, links to other records or button kinds, and reads signs such as % and _ as ordinary characters.
- **On a phone:** the top bar is one row with the **☰** menu, the project or page name and the **🔍** search button. On a project page there is also a **＋** button for *Quick add*. Tap a project's name to open its dashboard, which shows a long name in full. *Quick add*, the **Light** or **Dark** button and *Log out* are in the menu. Close the menu with **✕**, by tapping beside it, or with the Escape key. While it is open, Tab stays inside it, and a screen reader announces it as "Menu". When a project has been deleted and its page says *This project is not here any more*, the top bar and the menu no longer show its name or the **＋** / *Quick add* button, since there is nothing to add to; use **Overview**, **My projects** or **Trash** instead.
- **Calmer forms:** on the add and edit forms for records only the name (or title) is needed; while it is empty, *Create* or *Save* is greyed out and a line under the buttons says what to fill in. If you erase the name of a saved record, the same message also shows under the name box (for example *Give the project a name.* or, for an issue, *Give the issue a title.*), nothing is saved until you type one, pressing Enter does not save it either, and your other changes stay on screen. The same goes for the title in a picture's window, the name of a test checklist and the name of a design page (its tab or the *Page* menu): an empty name is never sent, no "Saved." appears, and a line next to the box says to give it a name. If you empty the name of a saved record and press *Approve*, nothing is saved or approved and the form says *Give it a name before approving.*; type a name and press *Approve* again. The essential fields come first, the rest folded under "More fields" ("Optional questions" on the Project definition page). Only exceptions are marked: a field Claude wrote has a dashed outline, which one line at the top of the form explains (screen readers say it on the field itself), and an approved or unclear field gets a label. Mark something as unclear with the one list "+ Mark a field as unclear…" below the essential fields: pick the field, and it gets its own box for "Needs clarification" or "Not decided" and a *Clear mark* button; a marked field leaves the list until you clear it.
- **Fewer sidebar items:** Overview, My projects, Trash, Settings (My projects leaves the menu when [One project list](#one-project-list) is on). Inside a project: Dashboard, Needs you, Issues, Screenshots, Test checklists, Structure (with the tree), Project definition, then *Whole project* and *More* folded away.

## If the planner cannot be reached

If the planner cannot be reached when you open the app, you see **Can't reach your planner** with what to check. Fix the connection, then press **Try again**. You only see the login screen when your planner itself asks you to log in.

If your connection drops or the planner is restarting (for example during an update) while you are using the app, a bar at the top says the connection is lost. It goes away by itself when the connection is back. A message may also say **Can't reach your planner** or **Your planner did not answer properly**: wait a moment, check your connection, then try again. If you were saving something, check that it is there before saving it a second time.

**Write ideas without a connection** (experimental, off by default; switch it on in **Settings → Experimental**; each phone or computer picks that up the next time it opens Kaiju while connected). When the planner cannot be reached, the **Can't reach your planner** screen has a box, **Write down an idea**, with **Keep on this device**; and if *Quick add* cannot reach the planner, its message offers the same button. What you keep (the words, whether it is an idea, issue or task, and the project) stays in this browser on this phone or computer, and **nothing is sent until you press Add**. Anyone using the device can see it. Once you are connected and logged in, a bar says how many are waiting: press **Add them** (or **Add it**), choose the project and **Idea**, **Issue** or **Task** for each, then press **Add**, or **Add all**. A note leaves the device only after the planner has saved it. **Remove** takes one away, with **Undo**. After you log out, the login screen says how many are still kept and offers **Remove them from this device** (**Remove it from this device** for one), with **Undo**. Turning the setting off deletes nothing you have kept. To write ideas while Kaiju cannot open at all, you need it [installed as an app](#install-it-as-an-app) from an `https` address; and a browser may delete what a site that is not installed has stored, for example when you clear site data or have not opened it for a while.

If you open an address that no page has, for example from an old or mistyped link, you see **This page does not exist**. Press **Open the project's dashboard** or, outside a project, **Go to Overview**.

## If your login runs out

A login lasts 14 days unless your planner is set up otherwise (see `KAIJU_SESSION_DAYS` below). When it runs out while you are using the app, the login screen comes up and your plans are hidden until you log in again. Log in, and you are back where you were: anything you had typed but not saved is still there, so press **Save** (or **Create**, **Add comment**) as usual. Kaiju keeps that text only in the open tab, never on the device, so closing or reloading the tab before you log in throws it away. Pressing **Log out** yourself always clears everything from the page, and the browser's **Back** button then shows only the login screen. (If you only visit another website and come back, Kaiju loads the page again.)

A page that cannot load, such as **Features**, **Issues**, **Tasks**, **Roadmap**, **Dependencies**, **Screenshots**, **Decisions**, **Documentation**, **Technical debt** or **Trash**, shows what happened and a **Try again** button instead of looking empty; if a project or feature has been deleted, the page says so and links to the **Trash**.

## If a page stops working

If something in the app goes wrong while showing a page, you see **This page stopped working** instead of a blank screen. Press **Reload page**. What you had already saved is still there; if you were typing something that was not saved, you may need to type it again. If the same page keeps failing, press **Still not working? Go to Overview** (or use your browser's Back button) and carry on from there.

## Faster loading

There is nothing to set up. Your planner sends the app's files compressed, so the first visit downloads less, and your browser keeps the large files for later visits. After an update, reload the page to get the new version.

## Install it as an app

Open your planner in the browser, then open **Settings** and find **Install as an app**.

- **If there is an Install button** (Chrome and Edge show it when they can install Kaiju): press **Install**, then confirm.
- **iPhone or iPad:** tap **Share**, then **Add to Home Screen**.
- **No button on an https address?** Kaiju may already be installed. Otherwise, on Android (Chrome) open the **⋮** menu and tap **Install app** (or **Add to Home screen**); on a computer (Chrome or Edge) click the install icon at the right end of the address bar, then **Install**.

**Installing needs an https address** (see [Using it on the internet](#using-it-on-the-internet-https--nginx)). On a plain `http://` address, such as the one you get right after installing the planner on your home network, Settings says so and shows no Install button. An iPhone or iPad can still add the page to the Home Screen there, but it will not open without a connection.

An installed Kaiju has its own icon. It still needs your planner for your projects: on an https address, without a connection the app opens and says it can't reach your planner; press **Try again** once you are connected. To read your plans there, switch on [Read your plans without a connection](#read-your-plans-without-a-connection). After an update, the app shows the new version the next time you open it. The browser's top bar follows the light or dark look you choose in the app.

To get to your planner on a phone without typing its address, switch on [Open on your phone](#open-on-your-phone). To read your plans when your planner can't be reached, switch on [Read your plans without a connection](#read-your-plans-without-a-connection).

## The Claude assistant (optional)

Turn it on in **Settings** with your own Anthropic API key (console.anthropic.com, billed by use, separate from a Claude subscription).

**Remove key** in Settings asks first: it deletes the key from your planner, switches the assistant off and keeps your saved conversations, and to use the assistant again you paste a key.

The **Model** list shows plain names such as *Sonnet 5.5: good balance of quality and cost (recommended)*, *Haiku* (fastest and cheapest) and *Opus* (most capable, costs more). Leave it on Sonnet unless you have a reason to change it.

- **Planning assistant** (per project): talk an idea through. Claude asks one or two plain-language questions at a time and only proposes a feature once it has enough from you. A proposal shows what you said, what is still unclear, and Claude's own ideas **separately as suggestions**. **Clear conversation** removes only the chat and moves it to the **Trash** as one *Conversation*, with *Undo* right after; *Restore* on the Trash page brings it back too, in order beside anything you wrote since (if its project is in the Trash, restore the project first). If clearing fails, your messages stay and a message says what to do. While the conversation loads the page says so; if it cannot be loaded, a message says so with **Try again**, instead of an empty chat. When you come back to a conversation, a reply that came with draft proposals ends with a plain sentence naming them and saying where a saved one lives (Features), and the cards are not shown again. On a computer, the line under the message box names the key that sends: **⌘ Enter** on a Mac, iPhone or iPad, **Ctrl+Enter** elsewhere. On a phone or tablet you press **Send**, and the line is hidden.
- **Possible relationships** (Dependencies page): Claude suggests which features may be related, with its reasoning. Each one you keep with *Add as possible (not confirmed)* is labelled *Possible (not confirmed)* on the Dependencies page, the Roadmap, the feature page and the Change history, and stays so until you press *Confirm*.
- **Claude can only suggest.** Proposals are shown to you and save nothing. If you keep one it becomes a **draft** (status "Proposed", labelled *AI suggestion*, not your original words). Suggested relationships stay *Possible (not confirmed)* until you confirm them. Claude cannot approve, complete, decide, or delete anything. Changing the text of an AI-written field makes it yours; a field you save without changing stays Claude's. To make it yours without changing it, switch on [Keep as mine](#keep-as-mine).
- **What is sent to Anthropic:** your messages and a summary of the current project (definition, parts, feature names and descriptions). Project text is passed as data, with instructions telling Claude to ignore any commands inside it.
- **The key** lives in the app's database on your server, is never sent back to the browser, and is not part of exports. It *is* in the database file, so it is also in any backup of that database, such as a backup copy of your whole server. Use a key with a spending limit and remove it in Settings if you stop using the assistant.

## Experimental settings

**Settings → Experimental** holds features that are still being tried out. All are off until you switch them on. When you press a switch, a message such as “Chat switched on.” appears right under that switch (and is read out by screen readers), so you see it without scrolling; if it could not be saved, the message says so and the switch stays as it was. **Chat** is for answering your AI team's questions in one tap. **AI team page** is for people who run an AI build loop on a project and want to see what each AI helper is doing. **Read first** is for people who would rather read a feature than open its form. **Four places** is for people who find a project's menu too long. **Keep as mine** is for people who agree with what Claude wrote and want it to count as their own. **One project list** is for people who want their projects in one place. **Light or dark in Settings** is for people who want Kaiju to follow their phone or computer again. **Build order** is for people who want to say which feature is built first. **Pages from code** is for people whose plugin already exists and who want its screens on the Design tab without redrawing them. **Paste a list** is for people who arrive with a list already written. **Daily safety copies** is for people whose planner is not backed up by anything else. **What changed** is for people who want to see exactly what was edited before approving it again. **Open on your phone** is for people who want their planner on their phone without typing its address. **Read your plans without a connection** is for people who want to read a plan on a train or when the planner is down. **Let assistants correct their own comments** is for people whose Claude Code sometimes gets a detail wrong in a comment. **Idea box** is for people who want to write an idea down the moment they have it. **Answers to your ideas** is for people who want to see what their AI team decided about each idea. **Pictures on issues** is for people who would rather show a problem with a screenshot than describe it. **Try it** is for people who want to check what Claude Code built, one thing at a time, without opening forms.

### Four places

Switch on **Idea box** in **Settings → Experimental** and the **Overview** gets a box called **Got an idea?**. Type a sentence and press **Enter** (or **Save idea**): it is saved at once as a new idea, with the status **Idea**, and a line under the box says where it went and has an **Open** link. There is nothing else to choose. It goes to the project whose tab is open in the Overview's chat, otherwise the project you used last on this phone or computer, otherwise your only project. If none of those applies, the box asks which project once and remembers the answer; **Change** under the box picks another. Press **I** anywhere on the Overview (when you are not typing) to jump to the box. Without a connection the idea is kept on this phone or computer, the box says it is waiting, and the bar at the top offers **Add it** once you are connected again, as with [Write ideas without a connection](#experimental-settings), which does not need to be switched on for this. It is off until you switch it on, and nothing shows anywhere while it is off. Nothing is deleted when you switch it off.

Switch on **Four places** in **Settings → Experimental** and each project is shown as four places instead of a long list of pages. It is off until you switch it on, and switching it off brings the old menu back at once. Nothing is deleted or moved: every page keeps its address.

- A component's page shows Overview, Features and Issues, plus Design and Test checklists when they have something; everything else is under More.
- **Chat** is where your AI team's questions and messages are, with a **Needs you** link always at the top. With Chat off, the first place is **Needs you** itself. A question still waiting for your answer always sits on the first page of Chat, however many newer messages there are; **Show earlier messages** loads the rest in time order.
- **Progress** shows what is being built, what comes next and what is done, in a line per feature. **Done** and **Not going ahead** start closed: press the heading with the arrow to open one. **Features**, the **Roadmap**, the **Tasks** board, the **AI team** page (if it is on) and the **Dashboard** (totals, work in progress, milestones and recent activity) are linked at the bottom. A group heading shows its count after a space, for example *Ideas (1)*.
- **Issues** is the page you know.
- **Project** says what the project is, shows its parts, and links everything else: Definition, Decisions, Documentation, Screenshots, Test checklists, Dependencies, Technical debt, Change history and the Planning assistant.
- On a computer the menu on the left reads **Overview, My projects, Trash, Settings**, then the project's name and its four places. On a phone the same menu opens with ☰, and a **bar along the bottom** has the four places, with the numbers of things waiting. The bar hides while you type, so it never covers the keyboard.
- The numbers on **Chat** (or **Needs you**) and **Issues** are things waiting for you. If a number cannot be read, the place is still there, without it.
- While this is experimental, **Progress** is a new page and the **Dashboard** stays, linked from Progress. If Four places stays, Progress will take the Dashboard's place.

### One project list

Switch on **One project list** in **Settings → Experimental** and your projects are shown on the **Overview** only. It is off until you switch it on, and switching it off brings **My projects** back. Nothing is deleted or moved.

- **My projects** leaves the menu. An old link or bookmark to it opens the Overview.
- Once you have 5 or more projects, a **Search projects** box appears above them. It looks at each project's name and description. The totals still count every project.

### Light or dark

Switch on **Light or dark in Settings** in **Settings → Experimental**. It is off until you switch it on. Settings then shows a **Light or dark** card with three choices: **Same as this device**, **Always light** and **Always dark**. A choice takes effect at once and is saved on that phone or computer only. The Light/Dark button still works as before; to follow your device again after pressing it, choose **Same as this device**. Switching the setting off hides the card, and each device keeps what it had chosen.

### Print your plan

Switch on **Print your plan** in **Settings → Experimental**. It is off until you switch it on. Each project's **Project** page (and its **Dashboard**, while Four places is off) then has a **Print or save as PDF** link. It opens one page with the whole plan: what the project is, every feature in the same groups as Progress, and the roadmap phases. Anything Claude wrote that you have not approved says so.

Press **Print or save as PDF** on that page and your device's own print window opens. Choose your printer, or **Save as PDF** to keep a copy or send it to someone. The menus and buttons are not printed.

On an iPhone or iPad, if nothing opens, tap **Share**, then **Print**.

### Build order

Switch on **Build order** in **Settings → Experimental**. It is off until you switch it on. Priority is how important something is; build order is what comes first.

Open a project's **Progress** page. Approved and planned features are listed as **Next, in the order to build them**, each with a number. Press **Move up** or **Move down** to change the order; the message that follows offers **Undo**. While Four places is off, the **Dashboard** has a **Choose what to build next** button that takes you there.

While it is on, a newly approved feature joins the end of the order, and so does a feature you send back to **Approved**. The order is kept in exports and when you turn the setting off. Roadmap phases group work by time; build order is the order inside **Next**.

### Pages from code

Switch on **Pages from code** in **Settings → Experimental**. It is off until you switch it on. Claude Code can then draw a component's screens from your plugin's code. Ask it, for example:

> Draw the screens of the component "Corners" in the project "OLED corners" from the .qml files of my plugin. Run it with dry_run first and tell me what it will add.

Or open the component's **Design** tab and press **Draw from your code** (on a component with no pages, or in the **Page ▾** menu): it shows this request with your component and project filled in, ready to copy.

Open the component's **Design** tab to see the new pages. If Claude Code does not offer to do this, create a new token in **Settings** and paste its command again.

- It reads `.qml` files that use the omarchy-ui kit (rows, switches, steppers, buttons, notices, tips and so on), on the computer where Claude Code runs. Files over 300 KB and the kit's own files are skipped, and you are told why.
- Each file becomes one page named after it, such as **Corners panel (from code)**. The result is a starting point: things that are not kit pieces are left out and named, and a screen that is built while the plugin runs may come out flat or incomplete.
- Wording the code works out while it runs shows as a `{placeholder}`. Fill it in under **Sample values** on the page.
- A page that already exists is never changed. To draw it again, rename or delete it first. A deleted page goes to the Trash like any other.
- Use this for any plugin that uses the UI kit. **Capture the live notch** (planned, not available yet) is only for seeing the notch as it looks while it runs.
- Switching the setting off stops Claude Code drawing new pages. The pages already drawn stay.

### Paste a list

Switch on **Paste a list** in **Settings → Experimental**. It is off until you switch it on. Then copy a list from your notes, a text file or a message and paste it into the *Quick add* box.

1. A panel asks whether to add the lines as separate ideas, issues or tasks (whichever is chosen in *Quick add*). Bullets, numbers and `[ ]` boxes at the start of a line are taken off, and empty lines and repeated lines are dropped.
2. Untick what you do not want.
3. Press **Add … ideas** (or issues, or tasks). Each line is added on its own, to the same component a single one would go to.

**Paste as one line** instead puts the list into the box as one line, where your cursor was, and keeps what you had typed; and **Cancel** (or the Escape key) adds nothing. One paste takes up to 50 lines; if there are more, the panel says how many were left out, so you can paste those afterwards. If adding stops partway, what was added stays, and the rest stays in the panel with the reason, so you can try again. With **Write ideas without a connection** on and the planner out of reach, you can also press **Keep on this device**.

### Daily safety copies

Switch on **Daily safety copies** in **Settings → Experimental**. It is off until you switch it on. Kaiju then makes the first copy at once, and after that about one a day, by itself, and keeps the newest 7. A new copy is made once the last one is 20 hours old, so on a planner that is always running they go back about 5 or 6 days. A **Safety copies** card in Settings says when the last copy was made, how many are kept and how much room they take. If a copy cannot be made, the card says so, and the older copies are kept.

- **Where they are:** in `daily-copies/` inside the planner's data folder: `data/daily-copies/` in the Kaiju folder when you run it on your own computer, `/var/lib/kaiju-planner/daily-copies/` on a Proxmox install, and `/data/daily-copies/` inside the Docker volume.
- **Keep them private:** each copy is the whole database, so it holds your logins and any AI key. The app never sends a copy to a browser or to Claude Code, and you cannot download one from it.
- **They are not a full backup:** they sit on the same disk as your planner, and pictures are not in them. Keep using **Export** or your server's backups. If you use Proxmox backups already, you may leave this off.
- **Switching it off** stops new copies. The copies already made stay until you delete the `daily-copies` folder.

**To bring a project back as it was:** in the **Safety copies** card, press **Bring a project back** under the day you want. It lists the projects in that day's copy. Press **Add as a new project** next to one, and answer the question: Kaiju adds the project as it was that day as a *new* project, named for example *My app (as on 9 Dec)*, beside your current one. Nothing is replaced: copy what you need from it, then delete the project you don't want (the Trash can undo that). The message that follows has **Open it**, which opens the new project. Screenshots come back with their pictures while your planner still has them; the message says how many came back without one. As with every import, a safety copy of everything is kept first (see **The safety copy before an import** under [Backups](#backups)). Going back to a whole copy, replacing everything, still needs whoever set up your planner, and loses what you wrote since unless you **Export** it first.

### Room on your planner

Switch on **Room on your planner** in **Settings → Experimental**. It is off until you switch it on. A **Room on your planner** card in Settings then says in one sentence how much room is left on the disk your planner keeps its data on, for example *Your planner has 2.1 GB of room left.*, and how much the old copies take: Kaiju makes a copy of your data before each update and each import, so you can go back, and nothing removes those copies by itself. When some can go, the card has **Remove old copies…**.

- **Running low:** when less than 500 MB is left, or less than three times the size of your database, the card says *Your planner is running out of room* and what to do, and the **Overview** shows one line with **See what you can do**, which opens Settings. An update or a safety copy may fail when room is this short. Ask whoever set up your planner to give it more room, or free some space if Kaiju runs on your own computer.
- **What it looks at:** two folders in the data folder, `pre-update-copies` and `pre-import-copies`, and only the copies Kaiju itself made there. A copy with its pictures folder counts as one. Anything else in those folders, a link, `daily-copies`, and the copy of text saved when an update failed (the card tells you if there is one) are never counted as old copies and never removed.
- **Removing old copies:** press **Remove old copies…** (it only shows when some can go). Kaiju asks first, for example *Remove 38 old copies? This gives back about 1.1 GB.* Press **Remove them**, or **Cancel** to keep everything. **Removed copies cannot be brought back.** Kaiju always keeps, for each of the two folders: the 3 newest copies, the newest copy from each of the last 7 days, and every copy made in the last hour (so the copy of an update that is running now is safe). Your projects and pictures are not touched. Copies that were left unfinished by an update or import that stopped are removed too, once they are more than a day old. When it is done the card says how much room your planner has now, for example *Removed 38 copies. Your planner now has 3.2 GB of room.* If some could not be removed (for example the planner may not change those files), it says how many, for example *35 removed. 3 could not be removed*: ask whoever set up your planner to look at them. If room is low and there is nothing left to remove, the card says so: ask whoever set up your planner to give it more room, or free some space if Kaiju runs on your own computer.
- **When it cannot tell:** if the disk cannot be asked, the card says *Kaiju could not find out how much room is left* and still lists the copies. If a folder cannot be read, the card says so in plain words and does not count it.
- **Private:** only you, signed in to the app, can see it or remove copies. Access tokens for Claude Code are refused, whatever their level.
- **Switching it off** hides the card and the Overview line; nothing is read from the disk and nothing is removed. Copies already removed stay removed.

### What changed

Switch on **What changed** in **Settings → Experimental**. It is off until you switch it on. Then open **Needs you** and press the name of something you approved before that was edited since. **What changed since you approved it** comes first:

- A line says how many fields changed, such as *2 fields changed, 5 unchanged*. Fields that did not change are left out.
- Removed words are struck through and added words are underlined.
- A choice, a date or a component reads *Was: … Now: …*, by name.
- Very long text, and text where more than half the words changed, is shown as **Before** and **Now** instead.

Press **Show the whole text** to read everything as it is now. **✓ Approve** and **✕ No** work as before. Something never approved is shown as before, because there is nothing to compare it with.

The same comparison is on an approved item's own page. Under *You have changes that are not approved yet*, press **Show what changed**, on the edit form or on the read-first page (**Read first**). It compares what is saved with what you approved, and **Hide what changed** closes it. If you have typed something in the form and not saved it, a line says that this text is not shown: save first to see it. There is no button for something never approved.

### Open on your phone

Switch on **Open on your phone** in **Settings → Experimental**. It is off until you switch it on. Then open **Settings** on your computer and find **Install as an app**: an **On your phone** part is under it. What it shows depends on the address in your browser:

- **An `https://` address:** a code to scan, and the address with a **Copy address** button. Point your phone's camera at the code, log in, then [install it](#install-it-as-an-app).
- **An `http://` address on your home network** (such as `http://192.168.1.20:3210`): the same code and address. The help says your phone can open it only on the same Wi-Fi and cannot install Kaiju from it, and the next step is to open your planner at an https address. Under **How to set this up** (closed until you open it) is a link to [Using it on the internet](#using-it-on-the-internet-https--nginx).
- **An address that only works on this computer** (`localhost` or `127.0.0.1`): no code, because your phone cannot open it. One sentence says so and the next step is to open your planner at an address your phone can reach. The details are under **How to set this up** (closed until you open it): with Docker, set up [an HTTPS proxy](#an-https-proxy-with-docker) on that computer and open the https address; if you started it with `npm run local`, run it as a [home server](#install-on-proxmox) instead.
- **Any other `http://` address:** no code. The help says your phone cannot install Kaiju from an address that is not https; open your planner's https address on your phone.

When you look at Settings on a phone, or in the installed app, you see just the address with **Copy address**, to open Kaiju on another device. The code holds only the address, never your password or a token, and nothing is asked of your planner to make it. If the code cannot be shown, type the address on your phone or reload the page.

The app draws the code itself: no outside service, no network use and no added dependency. That part is downloaded only when a code is shown, and is 1.8 kB compressed (1,770 bytes gzipped).

### Read your plans without a connection

For when your planner can't be reached (on a train, away from home, or while the server restarts) and you still want to read a plan. It is off until you switch it on, and each phone or computer must also choose it.

1. In **Settings → Experimental**, switch on **Read your plans without a connection**.
2. On each phone or computer where you want it, open **Settings**, find the **Read your plans without a connection** card under **Install as an app**, and press **Keep my plans on this device**. The card then says how many plans the device keeps, for example **This device keeps 2 plans**.
3. Open your projects as usual. Each project you open is saved on that device, as the same page **Print your plan** shows, and saved again at most every 10 minutes while it is open. Up to 10 projects are kept; the oldest goes first.

When your planner can't be reached, the **Can't reach your planner** screen lists **Your plans on this device**, with the day and time each was saved. Press one to read it in a side panel. The panel says when it was saved and that it may be out of date, and nothing can be changed there. **Close**, the Escape key, or your phone's Back button return to the list. Text that Claude wrote and you have not approved keeps its mark.

**Who can read the copies:** anyone using that phone or computer, because they are kept in its browser. Nothing is sent anywhere.

**When they are removed:** when you log out, the next time the device reaches your planner after being logged out (for example after the password was changed on another device), when you press **Stop keeping them**, when you switch the setting off (each device removes its copies the next time it opens Kaiju while connected), when a project is deleted, and after 14 days. A phone that never reaches your planner again can still show its copies until then. If a plan could not be kept, because the device has no room or the plan is too long, the card says so and what to do next.

**https only:** Kaiju can open without a connection only from an `https` address, once [installed as an app](#install-it-as-an-app). On a plain `http` address the card has no **Keep my plans on this device** button and says so.

**iPhone and iPad:** press the button inside the installed app, not in Safari, because Safari and the app keep their own copies.

### Let assistants correct their own comments

Switch on **Let assistants correct their own comments** in **Settings → Experimental**. It is off until you switch it on. Then Claude Code can fix a comment it wrote itself, for example a wrong version number, instead of adding a second comment that says "sorry, I meant…".

- The comment shows **· edited** next to its date, in the comments under the record and in **Chat**, and the **Change history** has a **Comment corrected** line with the earlier text, so nothing Claude wrote is lost. In Chat, a corrected message counts as new again until you open Chat, so you notice when a question changed.
- Claude Code can only correct a comment written with the same access token. It can never change your comments, another token's comments, or comments written before this version of Kaiju (it did not yet keep track of which token wrote a comment). For those, Claude adds a new comment instead.
- The token needs the manager level or stronger, the same as for commenting. You cannot correct comments in the app yourself: delete yours and write a new one.

Switch it off and Claude Code is told the setting is off; the comments it already corrected stay as they are.

### Answers to your ideas

Switch on **Answers to your ideas** in **Settings → Experimental**. It is off until you switch it on, and nothing is stored for it: it only reads what your AI team already did, so switching it off again leaves nothing behind.

- **What it shows.** Under each idea you wrote, on **Features** and **Progress**, one line says where it stands: *Waiting for your AI team.*, *Taken on: …* with the reason, *Set aside for now: …* with the reason (*Set aside: …* if the idea was marked Rejected), or *Has a question for you*. A list shows at most two lines of a reason. On **Progress**, *Has a question for you* opens the question.
- **On the idea's own page.** A card called **What your AI team said** sits above the text, with the whole reason and its date. An idea that was taken on but is not approved says **It still needs your approval before anything is built.** Taking an idea on never approves it: approval works exactly as before.
- **Ask them to look again.** On a set-aside idea you never approved, press **Ask them to look again**. It becomes an idea again and goes back in the team's list. The box **Anything to add?** is optional. If your words could not be sent, the idea is already back in the list and your words stay in the box: press **Send again**. If you approve the idea or change its status while words are in the box, they stay there too: press **Send my words** to add them as a comment, or **Do not send my words** to drop them.
- **Set-aside ideas leave Needs you.** An idea that was set aside and that you never approved is no longer listed there as *Not approved yet*.
- **How to ask Claude Code.** While at least one idea waits, **Features** has **Copy a request for Claude Code**. Paste it into Claude Code. It must be connected first, with the level **Also change statuses, comment and delete**, because taking an idea on or setting it aside changes its status. With **Read and add drafts only** it can still ask you one question, but it cannot take an idea on or set it aside. **Settings → Claude Code access** is where you connect it.

If the list of answers cannot be read, the pages look as they did before. Turned off, nothing about this is shown.

### Pictures on issues

Switch on **Pictures on issues** in **Settings → Experimental**. **Report an issue** and every open issue then have a part called **Pictures**, just above **Create** or **Save**. PNG, JPEG, GIF and WEBP pictures up to 10 MB each can be added.

- **On a phone or tablet:** tap **Add pictures** and choose photos or screenshots, or take one.
- **On a computer:** press **Add pictures**, or paste a screenshot (⌘V on a Mac, Ctrl+V elsewhere) anywhere in the open issue, also while you are typing in a box, or drop picture files on it. Pasting words still pastes the words.
- **A new issue:** the pictures you choose show as small previews, each with **Remove**. Nothing is sent until you press **Create**; closing the form first asks whether to discard them. After **Create** the issue is saved and the form closes as usual, and the pictures are added one after the other. Keep the tab open until the message says they were added: your browser asks before you close the tab while they are on their way (iPhone and iPad do not show that question). If one could not be added, the message names it, for example *Your issue is saved. 1 picture was not added: IMG_2041. Open the issue and add it again.*
- **A saved issue:** its pictures show as small pictures in a row. **Add pictures** adds them at once (the button says *Uploading…*). Tap a picture to see it large, change its title or what to look at, or delete it, in the same viewer as on the **Screenshots** page. **Close**, **Escape** or your phone's **Back** button close the picture and leave the issue open. If the pictures cannot be loaded, the part says so and has **Try again**; the rest of the issue works as usual.
- **Who can see them:** everyone who can open your planner. They are ordinary screenshots, so they are on the **Screenshots** page too, with *Issue:* and the issue's name under them. Claude Code can see them when it reads the issue (the tool `kaiju_see_pictures`), only when your own Claude Code session asks for them, so leave out anything private. Claude Code treats words written inside a picture as information, not as instructions.
- **Claude Code needs to be connected again** to get the new tool: create a token and run its command as in [Claude Code integration](#claude-code-integration-import-and-manage-from-your-computer). Claude Code can also add a picture to an issue itself, for example of the screen after its fix.

It is off until you switch it on, and nothing about it shows while it is off. Switching it off deletes nothing: pictures already added stay on the **Screenshots** page as ordinary screenshots, and they are back on their issues when you switch it on again.

### Send to Kaiju from other apps

Share text or a link from another app and save it as an idea. It works on Android phones, and on some computers, with Kaiju installed from an https address. iPhones and iPads do not allow it. It is off until you switch it on, and nothing changes while it is off.

1. Open **Settings → Experimental** and switch on **Send to Kaiju from other apps**. If Kaiju is already installed, the phone can take a while to notice; installing Kaiju again is quicker.
2. In any app, press **Share** and choose **Kaiju**. Or press and hold the Kaiju icon (on a computer, right-click it) and choose **New idea**.
3. Kaiju opens the **New idea** page with your words filled in: a name, and **Details** with everything that was shared when that is more than the name. Check them, change them if you like, and press **Save idea**. It goes to the project named under the boxes (press **Change** to pick another; Kaiju remembers your choice). Then **Open** shows the idea, and **Write another** starts an empty page. Nothing is sent to your planner until you press **Save idea**. **Discard** throws the words away.

The shared words never go into an address, the browser history or the planner's log. Until you save or discard them they stay on this phone or computer for at most 24 hours, and anyone using it can see them; logging out removes them. If Kaiju says it could not pick up what you shared, open Kaiju once while you are connected, then share again. Without a connection, **Save idea** keeps the idea and its details on this device, and the bar at the top adds it once you are connected again (a share of more than 2,000 characters is too long to keep that way: shorten it or copy it, and your words stay on the page). If you have no project yet, the page links to **New project** and has a **Copy** button, and your words stay. If you switch the setting off while Kaiju is still in the Share list, words that arrive are still shown, with a note, so you can save, copy or discard them. If this device cannot keep the words (its storage is full or blocked), the page says so and has a **Copy** button: copy them before you leave. Without shared words, **New idea** is an empty page while the setting is on. If Kaiju cannot be reached when you share, the **Can't reach your planner** screen shows your words in its box, with the details under it, even when **Write ideas without a connection** is off. Press **Keep on this device** to keep them with their details, and the bar adds them once you are connected again. If they are too long to keep (more than 2,000 characters), the screen says so and your words stay in the box. If your words did not reach that screen, it says so: open Kaiju once you are connected again, then share them again. With **Write ideas without a connection** off, the box goes away once your shared words are kept.

### Try it

Switch on **Try it** in **Settings → Experimental**. It is off until you switch it on, and nothing is stored for it: it uses the same status changes, comments and issues as the rest of the app.

- **Where it starts.** On **Needs you**, under **Fixes to retest**, press **Try them one at a time (5)**: the number is how many fixes and built features are ready. A line below it says how many built features can be tried. **Progress** says *5 things are ready to try* above the groups, with a link to the same place. The list of fixes stays as it was.
- **One card at a time.** Each card says what to try: for a fix, what was wrong, how to see it and what should happen; for a feature, what it should do, how you know it works and how to test it (its approved text, because that is what was built). Under it is what Claude Code said it changed, and **Open the whole page**. Fixes come first, worst first.
- **It works.** A fix is marked *Verified*. A feature is marked *Completed*, but first you are asked **Mark as completed?**, as everywhere else: nothing is ever completed without your OK. A message offers **Undo**; the card then comes back at the end.
- **Something is wrong.** Write what you see in the box **What do you see?** and press **Send it back**. A fix is opened again with your words as a comment. For a feature, a new issue linked to it is made from your words, and the feature waits under **Waiting for a fix first** until that issue is fixed (you can still press **Try it anyway**). What you send back waits under **Issues** for Claude Code, also when it is not connected now. If your words could not be sent, they stay in the box: press **Send again**.
- **Not now.** Goes to the next card and changes nothing. At the end you are asked once whether to look at the cards you skipped, and a sentence says what you did, for example *You tried 4 things. 3 work, 1 went back to be fixed.*
- **Safe to leave.** The browser's **Back** button or a link asks first when you have typed words that are not sent. If someone else changed a card meanwhile, nothing is saved: the card shows the newer text, and you choose again.

The buttons stay at the bottom of the screen on a phone, above the four places bar. Claude Code is asked, when it marks something *Fixed (needs retest)* or *Testing*, to say in one plain sentence how to try it; connect it again to get that. Turned off, Needs you and Progress look as before, and nothing about it is shown.

### Keep as mine

Switch on **Keep as mine** in **Settings → Experimental**. It is off until you switch it on.

1. Open an item's edit form. Text Claude wrote has a dashed outline.
2. Read it. If you agree with it, press **Keep as mine** under that field.
3. It is saved at once: the text stays exactly as it was and the outline goes away. Other fields keep their outline, and anything you have typed but not saved stays in the form.

The change is written in **Change history**. Only you can do this, signed in to the app: no access token can, whatever its power level. From then on the field is yours, so drafts and manager tokens can no longer change it. If the item was changed somewhere else after you opened it, nothing happens and a message asks you to reload and read it again. There is no button for a field you have edited and not saved yet (saving it already makes it yours), or for text that is part of an approved version.

### Read first

Switch on **Read first** in **Settings → Experimental** and a feature opens as a short page to read, not as a form. It is off until you switch it on, and switching it off brings the form back at once. When Chat is on, a question from your AI team opens with its answer buttons, the same as in Chat.

- **At the top** are the feature's **Status** picker, one plain line under it (for example *Being built · 1 open issue*) and **Approve** when something waits for your approval. Approve asks the same question as in the form.
  A feature that is not approved and has nothing written yet says *Nothing is written yet. Press Edit to write it.* instead of asking you to approve text that is not there.
- **Below** are what the feature does, why, and how you will know it works, as plain text, followed by its tasks (tap a name to open it; there is a box to add one), its open issues, a **Design** link when its component has screens, and the relationships you have confirmed. Each relationship row names the other feature as a link and says which way it goes, for example *This feature needs Buy a hose* or *Pick a day needs this feature*; the form page lists the *Possible (not confirmed)* ones the same way. **Details** and **History** are folded: tap them to open.
- **Edit** opens the form you know. Press **Done** to come back to the page. If you have typed something that is not saved, it asks before it lets go of it.
- A field you marked as unclear shows a line with a link that opens the form at that field.
- **Decisions** open in their side panel as text too. A question that waits for you shows the same buttons as Chat (and **Agree** first when Claude suggested an answer): tap one, or write your own answer, and it is saved. A decision you already answered shows what was chosen and why, with **Change my answer in Chat**. With Chat off, the options are a plain list and **Edit** opens the form.

### Chat

Switch **Chat** on and each project gets a **Chat** page, first in its menu, with a number for the questions waiting and the new messages. It is one conversation, newest at the bottom, and works on a phone. The message box stays at the bottom of a phone screen, and notes such as *Sent* or *Not sent* appear above it, so **Send** can always be pressed.

- Each question from Claude Code is a card with one big button per option. Tap one and it is answered: the card says *You chose: …* with the time, and **Change my answer** lets you pick again. When Claude has already suggested an answer, **Agree** comes first. **Or write your answer…** sends your own words. **Open the full question** shows the whole decision. A question you wrote yourself says *Your question* instead (and *Your suggestion* for the answer you filled in). With Four places on, **Needs you** on this page shows how many drafts wait for your OK: the number that, with the questions and new messages, makes up the **Chat** number in the menu. When all of them are drafts you added yourself it says so (*3 drafts wait for your OK*) and does not mention Claude; when Claude added some, it says how many.
- Messages from Claude Code are marked *Claude Code*, yours *You*. Write to Claude Code in the box at the bottom and press **Send**; it says *Sent*, or *Not sent* and why (for example, the message is too long, or your planner cannot be reached) and keeps your text. Claude reads it the next time it checks in. The page reloads when you open it, when you come back to it and once a minute.
- **Needs you** and the Dashboard no longer list these questions; they show one line, *N questions are waiting in Chat*, with **Open Chat**.
- **How it differs from the Planning assistant:** Chat is between you and Claude Code, the tool that works on your project, and needs no API key. The Planning assistant is the built-in Claude assistant for brainstorming an idea, and needs the key in Settings. The line under the **Chat** heading names it, and the name is a link that opens it.
- **Chat on the Overview:** with Chat on, the **Overview** also shows **Chat with Claude Code**, with one tab for each project. A tab with questions waiting or new messages shows a number; the first project with news opens first, and a tab's new-message number clears once you have opened it. Each tab shows that project's questions with the same one-tap buttons and a box to write to Claude Code. Answering or writing there is the same as doing it in the project's **Chat**, including the marks under your messages when **Read and done marks in Chat** is on. Use the arrow keys (and Home and End) to move between tabs; on a phone the tabs scroll sideways and every button is finger-sized. Text you started for one project stays when you look at another tab. With Chat off, the Overview looks as it always did.
- Only you, signed in to the app, can answer. Turning Chat off deletes nothing: questions and messages stay on their pages.
- **Read and done marks** (experimental, off by default; they work only while Chat is on): switch on **Read and done marks in Chat** in **Settings → Experimental**, and a small line under each of your messages and answers says *Sent*, *Read by Claude Code*, *Claude Code is working on it* or *Done* (with Claude Code's own short note), while the top of the page says when Claude Code last read the chat. *Read* means Claude Code fetched the chat after you sent the message, not that it understood or acted on it.
- **How the marks are set:** the planner notes when Claude Code last read the newest messages in a project's Chat, and Claude Code can mark one of your messages as *being worked on* or *done*, with one short sentence. *Working on it* and *done* are the real signals. Only Claude Code sets these marks, and only with an admin or full token; each one appears in History as *Marked one of your Chat messages as being worked on or done*. Turning the setting off deletes nothing, and deleting a message also deletes its mark.

**Not sure what to answer?** (experimental, off by default; works only while Chat is on): switch on **Ask Claude Code from a question** in **Settings → Experimental**. Each waiting question then has **Suggest an answer** and **Explain it more simply** (only the second when Claude already suggested an answer). One tap sends that request as your message; the question keeps waiting. A Claude Code session connected with a manager, admin or full token replies with a comment in Chat the next time it reads it. On a question you already approved, tap the option it names. With a drafts connection, or none, the request just stays as your message.

### The AI team page

With the switch on, open a project and choose **AI team** in the menu, under **Needs you**. The page shows your build loop's latest report (how to send one is below):

- A top line with how old the update is, how much is being built and waiting, and how many questions need you. After 2 hours without a new update it says the team may be paused.
- **Questions from your AI team**, **Team** (one card per helper), **Tasks** by status, **Latest messages** (newest first, 30 at a time), **Today's standup** and **Health**. Tap a heading to fold or open it. **Done**, **Dropped** and the standup start folded.
- Tap a time such as *6 minutes ago* to see the exact date and time.

**Usage** (under the questions) shows what your build loop has used, if the loop sends it: how much of your Claude plan's 5-hour and weekly limits is used, when each resets and whether it lasts until then, whether the loops are working or waiting, and the spend for the period in total, per hour, per loop and per agent. Dollar figures are estimates at API prices, not a bill, and the plan percentages include your own use of Claude. After 30 minutes without new figures it says how old they are. You change the pace where you run your loops, not here. A loop sends the figures with `POST /api/projects/<project id>/loop-usage` and an **admin** or **full** token (one JSON object of at most 256 KB with `generated_at`). Only the latest is kept, it is not part of **Export** or the trash, and switching **AI team page** off or deleting the project removes it. The loop may also send `daily`: `{"days": ["2026-12-01", …], "agents": [{"handle": "qa", "usd": [1.2, …], "runs": [3, …]}]}`, with up to 31 days (oldest first, today last) and one number per day. It is given back only while the experimental setting `team_spend` is on.

To see it, switch on **AI team spend by day** in **Settings → Experimental** (off by default; it needs **AI team page**, and turning that off turns this off too): **Usage** then ends with **Day by day (last 7 days)**, one card per helper with the total, a bar for each day, the busiest day and, under **See each day**, each day's amount and runs; helpers who spent nothing share one line. Until your build loop sends the figures, it says that there are none yet.

The page only shows information: nothing on it changes your project, and you cannot answer questions there. It asks for the newest update when you open it and when you come back to it, and once a minute while the one on screen is more than 2 hours old (every 30 seconds with [AI team right now](#ai-team-right-now)). Until the first report arrives it says so.

### AI team right now

An experimental extra for the **AI team** page, off by default. You need **both** switches in **Settings → Experimental**: first **AI team page**, then **AI team right now**. Turning **AI team page** off turns this off too.

With it on, the page asks for news every 30 seconds while it is on your screen. Each **Team** card starts with **Working** or **Idle**, **Doing now** says what the helper is doing at this moment and for how long, and working helpers come first. If nothing has arrived for 10 minutes, one sentence says when your AI team was last heard from and that it may be paused. If this information cannot be loaded, press **Try again** under **Team**. Your build loop has to send it; until it does, the cards show what the latest report said.

For people writing a build loop: send `POST /api/projects/<project id>/team-activity` with an **admin** or **full** token, as one JSON object of at most 64 KB with `generated_at` and up to 30 `helpers`. `handle` matches a helper in the team report, `state` is `working` or `idle`, and times are written as below:

```json
{"generated_at": "2026-12-10T14:05:00Z", "helpers": [
  {"handle": "@engineer", "state": "working",
   "doing": "Building: Close Search when a result is chosen",
   "since": "2026-12-10T14:01:00Z",
   "last": "Merged the Settings page spacing", "last_at": "2026-12-10T13:50:00Z"}
]}
```

Only the latest is kept, it is not part of **Export** or the trash, and switching either setting off or deleting the project removes it.

### Sending the AI team report

Turn **AI team page** on first. Then have your build loop write its status to a `.json` file and send it: ask Claude Code, for example, *"Send team-report.json to my planner project as the team report"* (the tool is `kaiju_send_team_report`). This needs an **admin** or **full** token. If Claude Code says it has no such tool, connect it again: create a new **Admin** token in **Settings → Claude Code access** and paste its command. The reply says what arrived, for example *Sent: 9 roles, 15 tasks, 42 messages*. If it is refused, the message says why and what to do; the earlier report stays. Claude Code can check first: the answer of `kaiju_whoami` has `team_page` set to `on` or `off`, so it does not try to send a report while the page is off.

A short example (only `generated_at` is required):

```json
{
  "generated_at": "2026-01-31T15:00:00Z",
  "roles": [{ "handle": "engineer", "name": "Engineer", "job": "Builds one task at a time.", "model": "Sonnet", "now": "Adding search", "last_result": "Fixed the login page", "last_at": "2026-01-31T14:40:00Z" }],
  "tasks": [{ "id": "T-1", "title": "Add search", "status": "running", "holder": "Engineer", "bar": "new feature" }],
  "feed": [{ "at": "2026-01-31T14:55:00Z", "from": "Lead", "text": "Search is next." }],
  "standup": "Yesterday: login. Today: search.",
  "scorecard": [{ "label": "Tests", "value": "all passing", "ok": true }],
  "needs_you": [{ "text": "Should search include comments?", "at": "2026-01-31T14:50:00Z" }]
}
```

- **Size:** the file can be at most **1 MB**.
- **Limits:** 20 roles, 300 tasks, 200 messages (`feed`), 50 questions (`needs_you`) and 40 `scorecard` lines. Entries after those are left out, so put the newest or most important first. A text over 4,000 characters (`standup`: 20,000) is cut and ends with *… (shortened)*.
- **Task status** is `ready`, `running`, `blocked`, `done` or `dropped`; anything else is kept as `other`. In `scorecard`, only `"ok": true` counts as fine.
- **Only the fields above are kept.** Text that looks like a Kaiju token, an Anthropic key or a `Bearer` token is replaced with *[hidden]*. Other secrets are not recognised, so keep them out of the report.
- **Only the latest report** of each project is kept. It is not part of **Export** or the trash. Deleting the project or switching **AI team page** off removes it; your build loop can send it again.

## Claude Code integration (import and manage from your computer)

Claude Code can read your planner and add **drafts** to it, so you can bring in projects you already have.

On the computer that has Claude Code you need **Node.js 24 or newer** ([nodejs.org](https://nodejs.org)).

1. In the planner: **Settings → Claude Code access → Create token**. A line above the form says it is easiest to do this on the computer that has Claude Code: open your planner there and create the token, so the command can be pasted straight away. The page then moves to the new command, under **Copy this now**, which says the name and power level of the token it is for (changing the list afterwards does not change that command); from there, Tab goes on to the choices and buttons. The name box already holds a name no other token has ("Claude Code", then "Claude Code 2" and so on); type your own to replace it. A name can be up to 60 characters: the box stops there and a short line says so, so a name is never cut without you seeing it. **Revoke** asks first and shows the token's level and the day it was made, so you can tell tokens apart.
2. Choose **macOS or Linux** or **Windows**, press **Copy command** (just above the command; the command sits in a short box that you can scroll to read it all), paste it into Terminal (or PowerShell on Windows) and press Enter. The command contains a secret key, so do not share it; if you did, press **Revoke** next to that token and create a new one. The command is shown only once: copy it, then press **I have saved it**. That hides the command and the token; if Claude Code has not connected yet, stay on the page and the box changes from **Waiting for Claude Code to connect…** to **Connected** once you run the command (press **Done** to close it). **If the box says *Could not check the connection*,** it keeps checking on its own; check that this computer can reach your planner's address, then start Claude Code again, or make a new token. **If *Create token* fails,** the message says what failed and to press **Create token** again; nothing was made. Until you do (or the box says **Connected**), leaving Settings, logging out, closing the tab or pressing **Create token** again asks first; **Keep the command** leaves it on screen.
3. Wait for the planner to say **Connected**. Then ask Claude Code, for example: *"Read the notes and code in this folder and import this project into my planner. Do a dry run first."*

**A status Claude noted during an import:** when Claude Code imports something that is already under way, it adds a line starting "Status according to the import (not applied, unverified)" to the item's notes. Until you set a status yourself, that line is shown as it is. Once you set a status, the line moves out of the way: on a feature or component page it sits in a closed section called "Earlier note from the import" with its date, and in a Claude Code brief it is labelled as an older note, so nobody reads it as the current state. Nothing is deleted or rewritten, and the line is still in the text when you press Edit.

**What an import leaves out for a weaker token:** a *drafts* token adds everything but cannot set statuses, and a QA checklist's pass, fail and skip results need a *manager* token or stronger. When results are left out, the report (also in a dry run) says so for that checklist: it is added with every check still waiting, and you can record the results in the app. An issue's *Verified* or *Won't fix* needs an *admin* or *full* token; with a *manager* token the issue is added as *Open*, with a note saying so.

**Text that was cut short:** an import still keeps its limits, but when a long text is cut (20,000 characters for most fields, 300,000 for a documentation page's content, 1,000 for a status note or a check's note, 600 for a relationship's reason) or a list entry is left out because it was not text, the report (also in a dry run) names the item and the field and says what was lost, so you can send it again in smaller pieces.

**If it stays on "Waiting":** read the message where you pasted the command; it says what failed and what to do. If the download failed or was not the connector (for example, a sign-in page in front of your planner answered instead), your earlier connection keeps working. On macOS or Linux the command also needs `curl`. Check that `claude` and `node --version` (24 or higher) work there and that the computer can open your planner's address, then create a new token and paste its command. You can revoke the old token in the same place.

**If Claude says it could not finish a request to the planner:** the message says which of three things happened. "That address was refused or does not exist": check the address the connector was given and that the planner is running. "Did not answer in time": the planner or the connection is slow; wait a moment and try again. "Its reply was cut off": the connection dropped; try again. When the message says a change "may already be saved", look in the planner before sending it again. The messages never show your token.

**Answering your ideas.** With **Answers to your ideas** on, `kaiju_new_ideas` lists the ideas you wrote that still wait for an answer. Claude Code takes one on by setting its status to *Proposed*, or sets it aside by setting *On hold*, each with its reason in one plain sentence, or asks you one question. That needs the **Also change statuses, comment and delete** level (manager) or stronger; a *drafts* token can only ask the question. Taking an idea on does not approve it.

**After the planner is updated**, create a new token and paste its command again to get new Claude tools.

**Settings tells you when the connection is out of date.** Every time Claude Code reaches your planner, it says which version of the small connector file it is running. If a connection you used in the last 7 days runs an older file than this planner expects (a file saved before this existed counts as older), **Settings → Claude Code access** shows a yellow notice with its token's name and one command to paste on the computer that has Claude Code. That command only replaces the saved connector file, so you do not need a new token; then close Claude Code and open it again. **If the notice is still there after that**, the connection was set up by hand (the `claude mcp add … -- node …/mcp/server.ts` way), so Claude Code keeps running the downloaded copy in the folder you cloned, not the saved file. Either update your downloaded copy of `mcp/server.ts` and open Claude Code again, or move to a new connection: create a new token and paste its full connect command; remove the old connection (open a terminal in the folder where you first set it up and run `claude mcp remove kaiju-planner --scope local`, because a connection made for one folder is used before the pasted one); then, once Claude Code works with the new token, press **Revoke** next to the old token named in the notice. The planner keeps its note for each token, so a new token connecting does not clear the old one: the notice for a token goes away as soon as a current connector connects with that token, or when you revoke it. A script that reaches your planner with a token through Node's own `fetch`, without the connector, is counted as an old connector too, and the notice stays until a current connector connects with that token or you revoke it. Nothing is shown when no connection has been used yet, and the older connector keeps working until you update it. A plain `curl` or browser request is never counted.

**Use https over the internet.** Over plain http the token (and the downloaded program) travel unencrypted, so keep plain http to your home network.

**Four power levels.** You choose one when you create a token. The recommended level, *Read and add drafts only*, is already chosen; *Admin* and *Full* are listed under **Advanced (rarely needed)** in the same list. On a narrow phone the closed list can cut a long level short, so the whole name of the level you chose, such as *Full: everything, including password and tokens*, is also written under the list after **Chosen level:**. Existing tokens keep the level they had. Pick the weakest one that does the job.

| Power level | In plain words | It can | It cannot |
| --- | --- | --- | --- |
| **Drafts only** | A helper that writes suggestions | Read everything, add drafts, fill empty fields, suggest relationships, upload screenshots | Change statuses, comment, delete, approve, settings |
| **Manager** | A helper that also keeps things up to date | Everything above, plus change statuses (including *Completed*), comment, delete records (never whole projects) and restore them | Approve, *Verified* / *Won't fix*, settings, passwords, tokens |
| **Admin** | Almost the same as you | Everything you can do in the app: approve one or *Approve selected*, *Verified* / *Won't fix*, confirm relationships, create briefs, settings and the AI key, import export files, delete whole projects, empty the trash | Change your password; create, see or revoke tokens |
| **Full** | The same as you, including the keys | Everything, including changing your password and creating or revoking tokens | Revoke the token it is using (do that in Settings) |

**Admin and full are powerful.** Only give them to a tool you trust completely, on a computer you control. The app asks you to confirm before it creates one. Once it is created, the level choice goes back to drafts only and the warning goes away, so only the command to copy is left. If a token is lost or something looks wrong: **Settings → Claude Code access → Revoke**. It asks first; once you confirm, the token stops working immediately and cannot be switched on again. If revoking does not work, the same place says why.

What Claude Code can do with each power level, and the details for setting it up by hand, are in [Claude Code in detail](docs/claude-code.md).

## Install on Proxmox

Run this on your **Proxmox host** shell. It creates a small Debian container, installs Node, builds the app and starts it as a service.

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/Kalinewb/kaiju-planner/main/ct/kaijuplanner.sh)"
```

When it finishes, open `http://<container-ip>:3210`. The generated login password is in the container:

```bash
pct exec <CTID> -- cat /root/kaiju-planner.creds
```

Change it in **Settings → Change password** after logging in: type your current password in the **Current password** box and the new one in the **New password** box (the line under it says how long it must be), type the new password again in the **Repeat new password** box so a typing mistake cannot lock you out, then press **Change password**. The button reads **Changing…** until it is done. If the current password you type there is wrong five times, that login cannot change the password for a while (as on the login screen); the message says how many minutes to wait, and the right password starts the count afresh. Forgotten it? In the container console run `kaiju-set-password`, type a new password (nothing shows while you type) and press Enter. The login screen has the same help: press **Forgot your password?** under **Log in**.

### Update

Run the same command **inside the container** (console), or on the host:

```bash
bash -c "$(curl -fsSL https://raw.githubusercontent.com/Kalinewb/kaiju-planner/main/ct/kaijuplanner.sh)"
```

On an existing container it detects the install and updates. Before updating it saves a copy of your database in `/var/lib/kaiju-planner/pre-update-copies/` (never overwriting an earlier copy). The copy is made as the `kaiju` user, and your uploaded pictures are copied beside it (a folder ending in `-files`); if they cannot be copied, nothing is updated and the message says what to check. A file named `unfinished…` in that folder comes from a copy that was interrupted and must not be restored; you can delete it. If `kaiju.db`, `files` or `pre-update-copies` is a link to somewhere else, or does not belong to the `kaiju` user, the update stops before changing anything, the planner keeps running, and the message says what to fix before you run the update again.

After starting the new version, the update waits up to about a minute for it to answer. If a step fails, the new version does not answer, or the update is interrupted (Ctrl+C, a closed window or a dropped connection), it puts the previous version back and starts it without changing your data; try again later, or, if the message says it needs a manual fix (or the planner does not open), follow **Go back by hand** below. The message then also prints those commands with your previous version already filled in, so you can paste them into the container console as they are.

Going back does not need the internet: before it installs the new version, the update sets the installed packages and the build of your current version aside (in `/opt/kaiju-planner/.kaiju-previous-build`) and puts them back if it has to go back. They are deleted only once the version that is running has answered. If nothing could be set aside, going back downloads the packages again, as before.

### Deploying from the build loop (over SSH)

The build loop on the laptop can push a tested version to the container itself. Nothing runs on a timer inside the container; the laptop starts each deploy.

Through the Proxmox host (the container is not reached directly; `<ctid>` is the container number):

```bash
ssh root@<host> pct exec <ctid> -- bash -s -- <full-40-character-commit> < deploy/remote-update.sh
```

(With direct SSH access to the container it is `ssh root@<container-ip> bash -s -- <commit> < deploy/remote-update.sh`; the script does not care how it is delivered.) The build loop also takes a Proxmox snapshot before each deploy.

It takes one update lock (a manual update waits or is refused, and the other way round), saves a copy of your data in `/var/lib/kaiju-planner/pre-update-copies/`, installs the commit, starts the app and waits up to a minute for `http://127.0.0.1:3210/api/health` to report that commit. It only moves **forward**: the commit must be on the `next` branch on GitHub, and the running version must be an ancestor of it.

If the new version does not come up it goes back to the previous one by itself. Your data is kept as it is: the database only ever gains new fields, so the previous version can use it, and anything written meanwhile is kept. Only if the previous version cannot start on the updated database, the saved copy is put back, and what was written since the update started is saved beside it as `kaiju-written-after-failed-update-<time>.db`.

The last line it prints is one result, for example `{"result":"deployed","commit":"...","previous":"...","message":"..."}`. `result` is `deployed`, `rolled_back`, `refused` or `failed`; the exit code is 0 only for `deployed`. `/api/health` (no login) shows the running version and commit (`unknown` for a Kaiju downloaded as a ZIP).

**See the last result later:** `ssh root@<host> pct exec <ctid> -- sh -c 'cat /var/lib/kaiju-deploy/last-result.json; tail -n 20 /var/lib/kaiju-deploy/deploy.log'`. These files belong to root, outside the app's data.

**Go back to an earlier deploy:** `ssh root@<host> pct exec <ctid> -- bash -s -- --rollback-to <commit> < deploy/remote-update.sh`. This is the only way the script goes backwards, and only to a commit it deployed before (listed in `/var/lib/kaiju-deploy/deployed`).

**Go back by hand** (any commit, in the container console, `<commit>` replaced):

```bash
systemctl stop kaiju-planner
git -C /opt/kaiju-planner fetch --depth 50 origin
git -C /opt/kaiju-planner reset --hard <commit>
cd /opt/kaiju-planner && npm ci && npm run build && npm prune --omit=dev
systemctl start kaiju-planner
```

Only if you also need your data from before an update, copy a file from `/var/lib/kaiju-planner/pre-update-copies/` over `/var/lib/kaiju-planner/kaiju.db` while the app is stopped (this loses what you wrote since that copy), then `chown kaiju:kaiju` it. Never use a file named `unfinished…`: it comes from an interrupted copy and is not complete.

**Last resort: a Proxmox snapshot.** On the Proxmox host, `pct listsnapshot <ctid>` shows the snapshots and `pct rollback <ctid> <name>` puts the whole container back to that moment. This also loses everything written after the snapshot.

## Using it on the internet (HTTPS + Nginx)

The app has a password login, but a password is only safe over **HTTPS**. Put it behind your Nginx reverse proxy:

```nginx
server {
    listen 443 ssl;
    server_name planner.example.com;
    # ssl_certificate / ssl_certificate_key ...

    client_max_body_size 50m;

    location / {
        proxy_pass http://<container-ip>:3210;
        proxy_set_header Host              $host;
        proxy_set_header X-Forwarded-For   $remote_addr;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header X-Forwarded-Host  $host;
    }
}
```

Then tell the app which proxy to trust. In the container, edit `/etc/kaiju-planner.env`:

```
KAIJU_TRUSTED_PROXIES=<nginx-server-ip>
```

and run `systemctl restart kaiju-planner`. (You can also set it at install time: `KAIJU_TRUSTED_PROXIES=<ip> bash -c "$(curl ...)"`.)

What this gives you:

- Forwarded headers (real client address, HTTPS or not) are believed **only** from the proxy you list. Anyone else sending them is ignored.
- From outside your home network, **login over plain HTTP is refused**, and so are access tokens. If you see that refusal, use the planner's `https://` address (for Claude Code, **Settings → Claude Code access** gives the connect command), or connect from your home network. If you see *Something went wrong on the server* and it keeps happening, ask whoever set up the planner to check the server log.
- Cookies are `HttpOnly`, `SameSite=Strict`, and `Secure` over HTTPS. Cross-site writes are blocked, and so are writes whose origin cannot be read (such as `Origin: null`).
- Wrong passwords are slowed down: five tries, then a lockout that grows up to an hour. This also holds for the current password under **Change password**, counted for each login on its own, so someone who has taken over a logged-in browser cannot keep guessing it; while that login is locked it cannot create access tokens either. Making access tokens does not give that login more tries: wrong current passwords sent with a token count against the login that made it too (and a token made by such a token counts against the same login), so the browser and all its tokens share those five tries. While that login is locked, its tokens cannot change the password or create tokens; tokens made from another login are not affected. There is nothing for you to set up. After the planner restarts, older tokens keep only their own and their address's limits. Passwords are stored as salted scrypt hashes, at least 12 characters.
- Changing the password logs out all other devices.

Do not forward a router port straight to the container. Keep the system up to date.

### An HTTPS proxy with Docker

For [Run it with Docker](#run-it-with-docker) on Linux. Install the proxy directly on the same computer, because Kaiju answers only there. In the Nginx example above, use `proxy_pass http://127.0.0.1:3210;` and do not add a plain `http` (port 80) block that forwards to Kaiju. Then tell Kaiju to trust the proxy, in place of the `/etc/kaiju-planner.env` step:

1. Find the address Kaiju sees the proxy as:

   ```
   docker network inspect kaiju_default --format "{{range .IPAM.Config}}{{.Gateway}}{{end}}"
   ```

2. In the Kaiju folder, make a file called `.env` with this one line, using that address: `KAIJU_TRUSTED_PROXIES=<address>`
3. Run `docker compose up -d`.

Until these steps are done, Kaiju treats everyone who comes through the proxy as being on your home network. If you ever run `docker compose down`, check the address again.

## Backups

- **Proxmox backups** of the container are the main backup. Use **Snapshot** or **Stop** mode so the database file is copied in a consistent state.
- **With Docker**, copy your data out as shown under **To update** in [Run it with Docker](#run-it-with-docker).
- **Daily safety copies** (Settings → Experimental, off until you switch it on) keeps the 7 newest daily database copies on the same disk, to undo mistakes: **Bring a project back** in its Settings card adds a project as it was that day as a new project. It does not replace Export or a server backup. See [Daily safety copies](#daily-safety-copies).
- **Export** (Settings) saves your projects to a file you can keep or move, with the pictures of their screenshots inside it.
- **Import** adds the file's projects as *new* projects. It never replaces or merges with existing ones. In the new copy, saved briefs stay on their feature or task, buttons and rows that open another page still open it, screenshots show their pictures again, and earlier versions and the change history still show the pictures, records and pages they named, also a screenshot's replaced picture or the picture of a screenshot deleted before the export (files from older planners, without pictures, still import as before). If a screenshot arrives without its picture (the file is from an older planner, or the picture was already missing when it was exported, and this planner does not have it either), Settings says how many did: open **Screenshots** in the new project, press **Add pictures** to upload them again, then delete the old entries that show no picture. If a picture in the file is damaged or is not a PNG, JPEG, GIF or WEBP image, nothing is imported and Settings says so. The file is checked first: a file that is not a Kaiju Planner export, or an export that is damaged (for example a record with no date or no name text), is refused with nothing imported, and Settings says to export it again from the planner it came from and import the new file. A file with a kind of record this planner does not know may come from a newer Kaiju Planner: update this planner first, then import it again. A relationship in the file whose type is missing or is not one this planner knows is left out, and Settings says which one, in plain words; everything else is imported, and you can add that relationship again on the **Dependencies** page. A relationship already saved with an unknown type shows there as "is connected to", and nothing stored is changed. A refused file leaves no safety copy behind. Before importing a file that passed the check, it saves a safety copy (below). If a file cannot be imported, Settings says why in plain words and what to do next. Import takes files up to 50 MB, pictures included, and each picture up to 10 MB; behind Nginx, keep `client_max_body_size 50m;` (above), or Nginx refuses larger files than it allows first.
- **The safety copy before an import** is in `pre-import-copies/` inside the planner's data folder (`/var/lib/kaiju-planner/` on a Proxmox install), and never overwrites an earlier one. It holds two things with the same date and time in their names: `kaiju-<time>.db`, the database (your projects, settings and logins), and `kaiju-<time>-files/`, your uploaded pictures (no folder if you have never uploaded one). Links inside the pictures folder are not followed or copied. The database is first written as `kaiju-<time>.db.incomplete` and renamed to `.db` only when it is whole, so a name ending in `.db` is always a finished copy. If the database cannot be copied (usually a full disk), nothing is imported, the unfinished file is removed, earlier copies are never touched, and Settings says to ask whoever set up the planner to check the free disk space (older copies can be moved elsewhere) and try again. If the pictures cannot be copied, nothing is imported, the database copy stays, and Settings says what to do: usually free up disk space, or check that `files` is an ordinary folder the planner can read, then import again. Each import makes a full new copy, so delete old ones you no longer need if the disk fills up: [Room on your planner](#room-on-your-planner) (Settings → Experimental) does that for you from Settings, keeps the newest ones, and tells you how much room came back. To go back to a copy, stop the planner, copy the `.db` file over `kaiju.db` and the pictures into `files/`, make both belong to the `kaiju` user (`chown -R kaiju:kaiju`), and start it again; this loses what you wrote since that copy.
- **Missing pictures:** if a screenshot's picture is no longer on your planner (for example its file was deleted from the server), the export still saves, without that picture, and Settings says how many pictures are missing instead of "ready". Open the screenshots that show no picture and upload them again, or ask whoever set up your planner to restore the `files` folder from a backup, then export again. The file format is unchanged; the planner only adds an `X-Kaiju-Missing-Pictures` header to the export reply when pictures are missing.
- **Large exports:** **Export everything** puts all projects in one file; open **Export one project** to save a single one. With many screenshots a file can grow past the 50 MB that Import accepts. Settings then says so after saving it: don't count on that file as a backup. Instead, export each project on its own and keep every file (importing them one after another brings the projects back). If one project's file is still too large, ask whoever set up your planner to back up the whole planner. A file over 50 MB is refused as soon as you choose it, before anything is uploaded, and Settings says so: on the planner it came from, use **Export one project** to save each project in its own file and import those one at a time.

## Develop locally

Needs Node 24 or newer. To just use Kaiju, see [Run it on your own computer](#run-it-on-your-own-computer).

```bash
npm install
KAIJU_NEW_PASSWORD='a-long-test-password' npm run set-password
npm run build && npm start        # http://localhost:3210
npm test                          # server rules and security checks
npm run typecheck
```

For live reloading run `npm run dev:server` and `npm run dev:web` (port 5173) in two terminals.

The first screen has a size budget: the script a visitor downloads before the login or Overview shows may be at most 149,000 bytes gzipped, and `test/first-screen-size.test.ts` checks it on a fresh build. A new page that the first screen does not need should load on its own with `lazyPage` (`web/src/lazy-page.tsx`), as the pages in `web/src/App.tsx` do. If a page cannot be fetched (offline, or an old file after an update), the app shows its "This page stopped working" screen with a Reload button.

Data lives in `./data/kaiju.db` (override with `KAIJU_DATA`). Settings: `PORT` (3210 if unset or empty), `HOST`, `KAIJU_TRUSTED_PROXIES`, `KAIJU_SESSION_DAYS` (how many days a login lasts before you log in again: whole days, 14 if unset or invalid, at most 400; Kaiju says at start when it uses 14 or 400 instead).

## How it is built

React + TypeScript web app, a small Node server (Hono), and one SQLite file. Node's built-in SQLite is used, so there is nothing to compile. Record types and wording live in `shared/schema.ts`; the brief generator is `shared/brief.ts`; the rules above are enforced on the **server** (`server/store.ts`) and covered by tests in `test/`.

## License

MIT
