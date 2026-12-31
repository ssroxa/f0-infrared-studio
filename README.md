# Flipper IR Studio

A lightweight, browser-based infrared tool for **Flipper Zero**. Capture IR signals over USB serial, transmit them back to your Flipper, organize them into Flipper-compatible `.ir` files, or import and edit existing `.ir` files — all locally in your browser.

No build step, no backend, no frameworks. Just `index.html`, `style.css`, and `app.js` using the **Web Serial API**.

---

## Running it

### Hosted (recommended)

This repo deploys to **GitHub Pages** automatically via `.github/workflows/deploy.yml` on pushes to `main`. Open the Pages URL in a supported browser and connect.

### Local

Serve the folder over HTTP on localhost (Web Serial requires a secure context — `https://` or `http://localhost` — so opening `index.html` via `file://` generally will not work):

```bash
# Using Python
python -m http.server 8000

# Or using Node
npx serve .
```

Then open `http://localhost:8000`.

### Browser & hardware requirements

- **Browser:** Chrome, Edge, or another desktop Chromium browser with Web Serial support. (Firefox and Safari do not support Web Serial natively.)
- **Flipper Zero:** connected via USB and **unlocked** before connecting.
- **Baud rate:** defaults to **230400** (selectable: 115200, 230400, 460800, 921600).
- **Port conflicts:** close qFlipper, PuTTY, Flipper Lab, or other browser tabs using the serial port. The app distinguishes between port-not-found (Flipper unplugged/locked) and access-denied/busy (another program holding the COM port).

---

## Interface overview

The app has two workspace tabs: **Capture** and **Import / Edit .ir**. Dark mode follows your system theme by default, with a manual toggle in the top bar.

### Tab 1: Capture

#### 1. Connection
- Connect/disconnect over Web Serial.
- Automatically reads the firmware name/version/origin on connect (`device_info` probe plus CLI banner parsing — e.g. `mntm` for Momentum).
- Collapsible connection troubleshooting guide.

#### 2. Protocols (optional, off by default)
Fetch protocol definitions supported by your firmware so you know which protocol names decode on your device.

- **Privacy-first default:** protocol fetching is **off by default**. The app **never calls GitHub on page load**.
  - If enabled **before** connecting: waits until the Flipper's firmware is determined, then fetches.
  - If enabled **while** already connected: fetches immediately.
  - You can also fetch manually with the **Fetch protocols** button once enabled.
- **Source:** `lib/infrared/encoder_decoder` in the matching firmware repository via the GitHub Git Trees and Blob APIs (ignores root files and `common/`, decodes base64 blob content).
- **What it parses:** `InfraredProtocolVariant` entries (`name`, `address_length`, `command_length`).
- **Repo selection:** auto-detect from firmware (`Momentum`, `Unleashed`, `Xtreme`, `RogueMaster`, `Official`) or choose a preset/custom repo and branch/ref.
- **Local caching:** cached in `localStorage`. Load cache, export to a JSON file, import from a JSON file, or wipe the cache.

#### 3. Capture
- **Receive modes:**
  - `ir rx` (default, parsed) — decodes known protocols. Includes an **Also capture raw** toggle (**on by default**) so undecodable signals Flipper prints as raw are still collected.
  - `ir rx raw` — raw microsecond timings for remotes/protocols that don't decode cleanly.
- **COM parsing rules:**
  - Flipper prints parsed values in **big-endian** (e.g. `A:0x0F04 C:0xBB44`); they are stored in `.ir` as **little-endian 32-bit** bytes (`04 0F 00 00`).
  - Parsed COM signals ending with `R` (button-held repeats) are **ignored**.
  - Raw signals are added **as each capture completes** (when the expected sample count is reached, a new `RAW` header starts, max timings are hit, or a blank line delimits it) — you don't have to press Stop to see them.
- **Signal list:**
  - **Inline rename** — click a name, type, press `Enter` to confirm (unfocus) or `Esc` to revert.
  - **Drag and drop** to reorder signals.
  - **Transmit (`↗`)** — send the signal back through Flipper using `ir tx` (stops listening, transmits, and optionally auto-resumes listening via **Resume after send**, on by default). Raw transmissions use `ir tx RAW F:<freq> DC:<duty%> ...` and send up to 512 samples per the firmware limit.
  - **Ignore duplicates** toggle (**on by default**, signature-based).
- **Serial console:** live RX/TX/system log with auto-scroll toggle and a manual CLI command box.

#### 4. Export `.ir`
- Choose the output filename and an optional **multi-line file comment** — each line is written with a `#` prefix after the header.
- Live `.ir` preview with **Download `.ir`** and **Copy** buttons.
- Output follows Flipper's IR file format (`Filetype: IR signals file`, `Version: 1`, `#` separators). Raw captures default to `frequency: 38000` and `duty_cycle: 0.330000`.

Example output:

```text
Filetype: IR signals file
Version: 1
#
# Living room TV
# Captured from original remote
#
name: Samsung32_01
type: parsed
protocol: Samsung32
address: E0 07 00 00
command: 02 FD 00 00
#
name: RAW_02
type: raw
frequency: 38000
duty_cycle: 0.330000
data: 4489 4423 564 564 564 1682 564
```

---

### Tab 2: Import / Edit .ir

Load, inspect, edit, and re-export an existing Flipper `.ir` file without manually editing text.

- **Load files:** click **Import .ir file** or drag and drop a `.ir` file onto the signal list. Parses all buttons (both `type: parsed` and `type: raw`), along with header comments and filename.
- **Uncluttered by default:** the **Show signal info** switch is **off by default** so large lists stay clean. Turn it on to view protocol/address/command details or raw frequency/duty/sample timings.
- **Edit buttons:**
  - Inline rename (same UX as Capture: `Enter` confirms, `Esc` cancels).
  - Drag-and-drop reordering.
  - **Send (`↗`)** via connected Flipper (`ir tx`).
  - Delete individual buttons, **Clear** all, or start a **New empty file**.
- **Replace a signal (`↻`):** recapture any button's IR signal directly over USB.
  1. Click the replace button on a signal card.
  2. Choose **`ir rx`** (parsed) or **`ir rx raw`** and click **Start capture**. (Any active listening session is paused automatically.)
  3. Press the button on your remote. As soon as one signal is captured, listening stops and you're asked to choose:
     - **Replace** — swap in the new signal, keeping the button's existing name.
     - **Try again** — discard the candidate and capture another signal.
     - **Cancel** — close without changing anything (press `Esc` or click outside the dialog to do the same).
  4. Your previous listening session (if any) resumes automatically when the dialog closes.
- **Export:** filename, multi-line `#` comment editor, live preview, **Download .ir**, and **Copy**. The header also includes Connect/Disconnect controls so you can connect without switching tabs.

---

## Privacy & network usage

- Everything runs locally in your browser. Serial traffic never leaves your machine.
- Protocol definitions and user settings are stored in `localStorage` on your device.
- **No third-party requests happen on load.** Network requests to GitHub only occur if you explicitly enable/trigger protocol fetching (or click manual fetch).

## Project structure

- `index.html` — UI markup for both tabs, modals, and controls.
- `style.css` — light/dark themes, layout, signal cards, tabs, and modal styling.
- `app.js` — Web Serial connection, RX parsing, transmit, protocol fetching/caching, `.ir` building/parsing, import/replace workflows, and UI bindings.
- `.github/workflows/deploy.yml` — GitHub Actions workflow that publishes the static site to GitHub Pages on pushes to `main`.
