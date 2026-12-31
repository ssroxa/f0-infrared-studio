/* Flipper IR Studio - app logic
 *
 * Browser-side Flipper Zero IR capture tool.
 * - Connects via Web Serial API to the Flipper CLI
 * - Captures parsed (ir rx) and raw (ir rx raw) signals
 * - Builds Flipper-compatible .ir files
 * - Optionally fetches IR protocol definitions from firmware GitHub repos
 */

(() => {
  'use strict';

  // --------------------------- Constants ---------------------------
  const STORAGE_KEY = 'flipper-ir-protocol-cache-v1';
  const SETTINGS_KEY = 'flipper-ir-settings-v1';
  const COMMON_FREQ = 38000;
  const COMMON_DUTY = 0.33;
  const RAW_FREQ = 38000;
  const RAW_DUTY = 0.33;
  // Raw timings: ir rx raw reports microsecond timings as +/- values in some contexts,
  // but the CLI prints plain space-separated microseconds. We accept plain ints.
  const MAX_RAW_TIMINGS = 1024; // per Flipper docs

  // Known firmware name -> repo mapping (best-effort).
  const FIRMWARE_REPO_HINTS = [
    { match: /momentum|mntm/i, repo: 'Next-Flip/Momentum-Firmware', ref: 'dev', label: 'Momentum' },
    { match: /unleashed/i, repo: 'DarkFlippers/unleashed-firmware', ref: 'dev', label: 'Unleashed' },
    { match: /xtreme|-xwf|xwf/i, repo: 'Flipper-XFW/Xtreme-Firmware', ref: 'dev', label: 'Xtreme' },
    { match: /rogue/i, repo: 'RogueMaster/flipperzero-firmware-wPlugins', ref: '420', label: 'RogueMaster' },
    { match: /official|release|rc|dev/i, repo: 'flipperdevices/flipperzero-firmware', ref: 'dev', label: 'Official' },
  ];

  // --------------------------- State ---------------------------
  const state = {
    port: null,
    reader: null,
    writer: null,
    readLoopPromise: null,
    connected: false,
    connecting: false,
    disconnecting: false,
    rxMode: null, // 'parsed' | 'raw' | null
    rxBuffer: '', // line buffer for serial
    pendingRaw: null, // {name, frequency, duty_cycle, data: []}
    lastParsedSignature: null, // for dedupe of repeated 'R'
    lastSignalWasRepeat: false,
    signals: [], // {id, type, name, ...}
    nextId: 1,
    firmware: { raw: '', name: '', origin: '', version: '' },
    firmwareReady: false,
    protocolCache: null, // {repo, ref, fetchedAt, protocols: [...]}
    consoleLines: 0,
    txBusy: false,
    protocolFetchInFlight: false,
    // Import/edit workspace
    activeTab: 'capture',
    importSignals: [],
    importNextId: 1,
    importShowInfo: false,
    importFileLabel: '',
    // Replace-signal flow (Import/Edit tab)
    replace: {
      active: false,
      targetId: null,
      mode: 'parsed', // 'parsed' | 'raw'
      phase: 'idle', // 'idle' | 'capturing' | 'review'
      candidate: null,
      prevRxMode: null,
      shouldRestoreRx: false,
    },
  };

  // --------------------------- DOM ---------------------------
  const $ = (id) => document.getElementById(id);
  const el = {
    supportPill: $('supportPill'),
    supportDot: $('supportDot'),
    supportText: $('supportText'),
    btnTheme: $('btnTheme'),
    themeIcon: $('themeIcon'),
    themeLabel: $('themeLabel'),
    btnConnect: $('btnConnect'),
    btnDisconnect: $('btnDisconnect'),
    baudSelect: $('baudSelect'),
    connStatus: $('connStatus'),
    portInfo: $('portInfo'),
    firmwareInfo: $('firmwareInfo'),
    firmwareOrigin: $('firmwareOrigin'),
    optFetchProtocols: $('optFetchProtocols'),
    protoConfig: $('protoConfig'),
    repoSelect: $('repoSelect'),
    customRepoField: $('customRepoField'),
    customRepoInput: $('customRepoInput'),
    repoRef: $('repoRef'),
    btnFetchProtocols: $('btnFetchProtocols'),
    btnLoadCache: $('btnLoadCache'),
    btnExportCache: $('btnExportCache'),
    importCacheInput: $('importCacheInput'),
    btnWipeCache: $('btnWipeCache'),
    cacheMeta: $('cacheMeta'),
    protoCount: $('protoCount'),
    protoSource: $('protoSource'),
    protoList: $('protoList'),
    btnStartRx: $('btnStartRx'),
    btnStopRx: $('btnStopRx'),
    btnClearSignals: $('btnClearSignals'),
    optIgnoreDuplicates: $('optIgnoreDuplicates'),
    optCaptureRawInParsed: $('optCaptureRawInParsed'),
    optResumeAfterTx: $('optResumeAfterTx'),
    wrapCaptureRawInParsed: $('wrapCaptureRawInParsed'),
    signalList: $('signalList'),
    signalsEmpty: $('signalsEmpty'),
    signalCount: $('signalCount'),
    console: $('console'),
    autoScroll: $('autoScroll'),
    btnClearLog: $('btnClearLog'),
    manualCmd: $('manualCmd'),
    btnSendCmd: $('btnSendCmd'),
    irFileName: $('irFileName'),
    irComment: $('irComment'),
    btnDownloadIr: $('btnDownloadIr'),
    btnCopyIr: $('btnCopyIr'),
    irPreview: $('irPreview'),
    previewMeta: $('previewMeta'),
    toastWrap: $('toastWrap'),
    // Tabs / import-edit
    tabCapture: $('tabCapture'),
    tabImport: $('tabImport'),
    viewCapture: $('viewCapture'),
    viewImport: $('viewImport'),
    importIrInput: $('importIrInput'),
    btnNewIr: $('btnNewIr'),
    importFileName: $('importFileName'),
    importIrComment: $('importIrComment'),
    importIrPreview: $('importIrPreview'),
    importPreviewMeta: $('importPreviewMeta'),
    importSignalList: $('importSignalList'),
    btnClearImportSignals: $('btnClearImportSignals'),
    btnDownloadImportIr: $('btnDownloadImportIr'),
    btnCopyImportIr: $('btnCopyImportIr'),
    optShowImportInfo: $('optShowImportInfo'),
    btnImportConnect: $('btnImportConnect'),
    btnImportDisconnect: $('btnImportDisconnect'),
    importConnStatus: $('importConnStatus'),
    // Replace modal
    replaceModal: $('replaceModal'),
    replaceModalBackdrop: $('replaceModalBackdrop'),
    replaceModalTitle: $('replaceModalTitle'),
    btnCloseReplaceModal: $('btnCloseReplaceModal'),
    replaceModalText: $('replaceModalText'),
    replaceModeField: $('replaceModeField'),
    replaceStatus: $('replaceStatus'),
    replaceModalActions: $('replaceModalActions'),
    btnReplaceStart: $('btnReplaceStart'),
    btnReplaceCancel: $('btnReplaceCancel'),
  };

  // --------------------------- Utilities ---------------------------
  function escapeHtml(s) {
    return String(s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function escapeAttr(s) {
    return escapeHtml(s).replace(/`/g, '&#96;');
  }

  function commentLines(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .split('\n')
      .map(l => l.trim())
      .filter(Boolean);
  }

  function inferNameFromFile(fileName) {
    return String(fileName || '').replace(/\.[^.]+$/, '').trim() || 'imported_remote';
  }

  function toast(msg, kind = '') {
    const d = document.createElement('div');
    d.className = 'toast ' + (kind || '');
    d.textContent = msg;
    el.toastWrap.appendChild(d);
    setTimeout(() => {
      d.style.opacity = '0';
      d.style.transition = 'opacity .2s';
      setTimeout(() => d.remove(), 220);
    }, 2800);
  }

  function log(msg, cls = 'log-rx') {
    const line = document.createElement('div');
    line.className = 'log-line ' + cls;
    line.textContent = msg;
    el.console.appendChild(line);
    state.consoleLines++;
    // cap console lines to keep DOM light
    if (state.consoleLines > 1500) {
      const remove = state.consoleLines - 1200;
      for (let i = 0; i < remove; i++) {
        if (el.console.firstChild) el.console.removeChild(el.console.firstChild);
      }
      state.consoleLines -= remove;
    }
    if (el.autoScroll.checked) {
      el.console.scrollTop = el.console.scrollHeight;
    }
  }

  function logSys(msg) { log(msg, 'log-sys'); }
  function logTx(msg) { log('> ' + msg, 'log-tx'); }
  function logErr(msg) { log(msg, 'log-err'); }
  function logOk(msg) { log(msg, 'log-ok'); }

  function setConnStatus(kind, text) {
    const cls = kind === 'ok' ? 'badge-ok' : kind === 'warn' ? 'badge-warn' : kind === 'bad' ? 'badge-bad' : kind === 'accent' ? 'badge-accent' : 'badge-idle';
    el.connStatus.innerHTML = `<span class="badge ${cls}">${escapeHtml(text)}</span>`;
    if (el.importConnStatus) el.importConnStatus.innerHTML = el.connStatus.innerHTML;
    if (el.btnImportConnect) el.btnImportConnect.disabled = !!(state.connected || state.connecting || !('serial' in navigator));
    if (el.btnImportDisconnect) el.btnImportDisconnect.disabled = !state.connected;
  }

  function sleep(ms) { return new Promise(r => setTimeout(r, ms)); }

  function hexByte(n) {
    return (n & 0xFF).toString(16).toUpperCase().padStart(2, '0');
  }

  // Parse a numeric token that may be "0x..." or decimal.
  function parseIntAuto(tok) {
    if (tok == null) return NaN;
    const s = String(tok).trim();
    if (/^0x/i.test(s)) return parseInt(s, 16);
    if (/^[0-9a-fA-F]+$/.test(s) && /[a-fA-F]/.test(s)) return parseInt(s, 16);
    return parseInt(s, 10);
  }

  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }

  function sanitizeFileName(name) {
    const n = String(name || '').trim().replace(/[/\\?%*:|"<>]/g, '_').replace(/\s+/g, '_');
    return n || 'my_remote';
  }

  function nowIso() {
    return new Date().toISOString();
  }

  function fmtDate(iso) {
    try {
      const d = new Date(iso);
      if (Number.isNaN(d.getTime())) return iso;
      return d.toLocaleString();
    } catch { return iso; }
  }

  function downloadBlob(filename, content, mimeType) {
    const blob = new Blob([content], { type: mimeType || 'application/octet-stream' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 800);
  }

  function getSelectedRxMode() {
    const r = document.querySelector('input[name="rxMode"]:checked');
    return r ? r.value : 'parsed';
  }

  function getRepoSelection() {
    const sel = el.repoSelect.value;
    if (sel === 'auto') {
      const hint = detectFirmwareHint();
      return hint ? { repo: hint.repo, ref: hint.ref || el.repoRef.value.trim() || 'dev', label: hint.label } : null;
    }
    if (sel === 'custom') {
      const repo = el.customRepoInput.value.trim();
      return repo ? { repo, ref: el.repoRef.value.trim() || 'dev', label: 'Custom' } : null;
    }
    return { repo: sel, ref: el.repoRef.value.trim() || 'dev', label: sel.split('/')[1] || sel };
  }

  function detectFirmwareHint() {
    const hay = [state.firmware.name, state.firmware.origin, state.firmware.raw].filter(Boolean).join(' ');
    if (!hay) return null;
    for (const h of FIRMWARE_REPO_HINTS) {
      if (h.match.test(hay)) return h;
    }
    // Default to official if we recognize it as flipper firmware but unknown flavor.
    if (/flipper|firmware/i.test(hay)) return { repo: 'flipperdevices/flipperzero-firmware', ref: 'dev', label: 'Official (fallback)' };
    return null;
  }

  // --------------------------- Theme ---------------------------
  function systemPrefersDark() {
    try { return window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches; }
    catch (_) { return false; }
  }

  function applyTheme(theme, manual) {
    const t = theme === 'dark' ? 'dark' : 'light';
    document.documentElement.setAttribute('data-theme', t);
    el.themeIcon.textContent = t === 'dark' ? '☀' : '☾';
    el.themeLabel.textContent = t === 'dark' ? 'Light' : 'Dark';
    el.btnTheme.setAttribute('aria-label', t === 'dark' ? 'Switch to light theme' : 'Switch to dark theme');
    if (manual) state._savedTheme = t;
  }

  function initTheme() {
    const saved = state._savedTheme;
    if (saved === 'dark' || saved === 'light') {
      applyTheme(saved, false);
    } else {
      applyTheme(systemPrefersDark() ? 'dark' : 'light', false);
    }
    try {
      if (window.matchMedia) {
        const mq = window.matchMedia('(prefers-color-scheme: dark)');
        const listener = (e) => {
          if (!state._savedTheme) applyTheme(e.matches ? 'dark' : 'light', false);
        };
        if (mq.addEventListener) mq.addEventListener('change', listener);
        else if (mq.addListener) mq.addListener(listener);
      }
    } catch (_) {}
  }

  // --------------------------- Web Serial support ---------------------------
  function checkSupport() {
    const ok = 'serial' in navigator;
    if (ok) {
      el.supportDot.className = 'dot dot-ok';
      el.supportText.textContent = 'Web Serial available';
    } else {
      el.supportDot.className = 'dot dot-bad';
      el.supportText.textContent = 'Web Serial not available (use Chrome/Edge)';
      el.btnConnect.disabled = true;
      if (el.btnImportConnect) el.btnImportConnect.disabled = true;
      logErr('Web Serial API is not available in this browser. Use Chrome or Edge on desktop.');
    }
    return ok;
  }

  // --------------------------- Serial connection ---------------------------
  async function connect() {
    if (!('serial' in navigator)) {
      toast('Web Serial is not supported in this browser.', 'err');
      return;
    }
    if (state.connected || state.connecting) return;
    state.connecting = true;
    setConnStatus('warn', 'Requesting port…');
    logSys('Requesting serial port…');

    try {
      const port = await navigator.serial.requestPort();
      const baudRate = parseInt(el.baudSelect.value, 10) || 230400;
      logSys(`Opening port at ${baudRate} baud…`);
      await port.open({ baudRate });

      state.port = port;
      state.connected = true;
      state.connecting = false;
      state.firmwareReady = false;
      state.protocolFetchTriggered = false;

      const info = port.getInfo ? port.getInfo() : {};
      const usbId = (info.usbVendorId || info.usbProductId)
        ? `USB VID:PID ${fmtHex16(info.usbVendorId)}:${fmtHex16(info.usbProductId)}`
        : 'Serial port';
      el.portInfo.textContent = usbId;
      setConnStatus('ok', 'Connected');
      el.btnConnect.disabled = true;
      el.btnDisconnect.disabled = false;
      if (el.btnImportConnect) el.btnImportConnect.disabled = true;
      if (el.btnImportDisconnect) el.btnImportDisconnect.disabled = false;
      el.btnStartRx.disabled = false;
      el.manualCmd.disabled = false;
      el.btnSendCmd.disabled = false;

      port.addEventListener('disconnect', handleUnexpectedDisconnect);
      startReadLoop();
      await sleep(150);
      await probeFirmware();
      toast('Connected to Flipper', 'ok');
      logOk('Connected. Ready.');
    } catch (err) {
      state.connecting = false;
      state.connected = false;
      state.port = null;
      el.btnConnect.disabled = false;
      el.btnDisconnect.disabled = true;
      if (el.btnImportConnect) el.btnImportConnect.disabled = false;
      if (el.btnImportDisconnect) el.btnImportDisconnect.disabled = true;
      el.btnStartRx.disabled = true;
      if (err && (err.name === 'NotFoundError' || /no port selected/i.test(String(err.message)))) {
        setConnStatus('idle', 'Disconnected');
        logSys('No port selected.');
        return;
      }
      const msg = describeSerialError(err);
      setConnStatus('bad', 'Connection failed');
      logErr('Connect failed: ' + msg);
      toast(msg, 'err');
    }
  }

  function fmtHex16(v) {
    if (v == null) return '????';
    return '0x' + v.toString(16).toUpperCase().padStart(4, '0');
  }

  function describeSerialError(err) {
    const m = String(err && err.message || err || 'Unknown error');
    if (/failed to open|access denied|busy|in use|cannot open/i.test(m)) {
      return 'Port is busy / access denied. Another program is likely using the COM port (qFlipper, PuTTY, Flipper Lab, etc.). Close it and try again.';
    }
    if (/not found|no device/i.test(m)) {
      return 'Port not found. Is the Flipper connected and unlocked?';
    }
    if (/network error/i.test(m)) {
      return 'Serial connection error. Unplug/replug the Flipper and try again.';
    }
    return m;
  }

  async function handleUnexpectedDisconnect() {
    if (state.disconnecting) return;
    logErr('Serial device disconnected.');
    toast('Flipper disconnected', 'err');
    await cleanupConnection(false);
  }

  async function disconnect() {
    if (!state.connected && !state.port) return;
    state.disconnecting = true;
    logSys('Disconnecting…');
    try {
      await stopRx(true);
    } catch (_) { /* ignore */ }
    await cleanupConnection(true);
    state.disconnecting = false;
    logSys('Disconnected.');
    toast('Disconnected');
  }

  async function cleanupConnection(userInitiated) {
    const port = state.port;
    state.connected = false;
    state.firmwareReady = false;
    state.protocolFetchTriggered = false;
    state.rxMode = null;
    abortReplaceModalForDisconnect();
    el.btnConnect.disabled = false;
    el.btnDisconnect.disabled = true;
    el.btnStartRx.disabled = true;
    el.btnStopRx.disabled = true;
    el.manualCmd.disabled = true;
    el.btnSendCmd.disabled = true;
    setConnStatus('idle', 'Disconnected');
    if (userInitiated) el.portInfo.textContent = '—';

    try {
      if (state.reader) {
        await state.reader.cancel().catch(() => {});
      }
    } catch (_) {}
    try {
      if (state.readLoopPromise) {
        await state.readLoopPromise.catch(() => {});
      }
    } catch (_) {}

    try {
      if (state.writer) {
        state.writer.releaseLock();
      }
    } catch (_) {}
    state.writer = null;

    try {
      if (state.reader) {
        state.reader.releaseLock();
      }
    } catch (_) {}
    state.reader = null;

    try {
      if (port) {
        // Close only if still open.
        await port.close().catch(() => {});
      }
    } catch (_) {}

    if (port) {
      try { port.removeEventListener('disconnect', handleUnexpectedDisconnect); } catch (_) {}
    }
    state.port = null;
  }

  // --------------------------- Read / write ---------------------------
  async function startReadLoop() {
    const port = state.port;
    if (!port || !port.readable) return;
    const decoder = new TextDecoderStream();
    const inputDone = port.readable.pipeTo(decoder.writable).catch(() => { /* stream closed */ });
    const reader = decoder.readable.getReader();
    state.reader = reader;
    state.readLoopPromise = (async () => {
      try {
        while (true) {
          const { value, done } = await reader.read();
          if (done) break;
          if (value) handleIncomingChunk(value);
        }
      } catch (err) {
        if (state.connected && !state.disconnecting) {
          logErr('Read error: ' + (err && err.message || err));
        }
      } finally {
        try { reader.releaseLock(); } catch (_) {}
        if (state.reader === reader) state.reader = null;
        try { await inputDone; } catch (_) {}
      }
    })();
  }

  function handleIncomingChunk(chunk) {
    // Normalize CRLF/CR to LF and buffer by lines.
    state.rxBuffer += chunk.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    let idx;
    while ((idx = state.rxBuffer.indexOf('\n')) >= 0) {
      const line = state.rxBuffer.slice(0, idx);
      state.rxBuffer = state.rxBuffer.slice(idx + 1);
      handleLine(line);
    }
    // Also show partial prompt-less fragments in console (optional). Avoid spamming.
  }

  async function writeLine(text) {
    if (!state.port || !state.port.writable) throw new Error('Port not writable');
    if (!state.writer) {
      state.writer = state.port.writable.getWriter();
    }
    const data = new TextEncoder().encode(text + '\r\n');
    await state.writer.write(data);
    logTx(text);
  }

  async function sendCtrlC() {
    if (!state.port || !state.port.writable) return;
    if (!state.writer) state.writer = state.port.writable.getWriter();
    await state.writer.write(new Uint8Array([0x03]));
    logTx('^C');
  }

  // --------------------------- Firmware probe ---------------------------
  async function probeFirmware() {
    // The Flipper CLI prints a banner on connect in many builds; also `device_info` gives details.
    // We send a soft probe: "device_info" and parse lines for a short window.
    state.firmware = { raw: '', name: '', origin: '', version: '' };
    el.firmwareInfo.textContent = 'Reading…';
    el.firmwareOrigin.textContent = '—';

    try {
      await writeLine('device_info');
    } catch (e) {
      // Not fatal; banner may have already included info.
      logSys('Could not send device_info probe: ' + (e && e.message || e));
    }

    // Give the device a moment to respond; parse happens in handleLine.
    await sleep(700);
    if (!state.firmware.name && !state.firmware.origin) {
      // Fallback: try "info device" (some builds) - harmless if unknown.
      try { await writeLine('info device'); } catch (_) {}
      await sleep(500);
    }

    if (!state.firmware.name && !state.firmware.origin) {
      el.firmwareInfo.textContent = 'Unknown (no banner detected)';
      el.firmwareOrigin.textContent = detectFirmwareHint()?.label || 'Unknown';
    } else {
      renderFirmware();
    }

    // Firmware is now determined: if the protocol option was enabled beforehand, fetch now.
    state.firmwareReady = true;
    state.protocolFetchTriggered = false;
    if (el.optFetchProtocols.checked) {
      triggerProtocolFetch('firmware detected');
    }
  }

  function triggerProtocolFetch(reason) {
    if (state.protocolFetchInFlight || state.protocolFetchTriggered) return;
    if (!el.optFetchProtocols.checked) return;
    state.protocolFetchTriggered = true;
    logSys(`Protocol option enabled (${reason}); fetching firmware protocols…`);
    fetchProtocols();
  }

  function renderFirmware() {
    const name = state.firmware.name || state.firmware.origin || 'Unknown';
    const details = [state.firmware.origin, state.firmware.version].filter(Boolean).join(' · ');
    el.firmwareInfo.textContent = name;
    el.firmwareOrigin.textContent = details || (detectFirmwareHint()?.label || '—');

    // If auto-detect repo is selected, reflect hint in UI.
    if (el.repoSelect.value === 'auto') {
      const hint = detectFirmwareHint();
      if (hint) {
        el.repoRef.value = hint.ref || el.repoRef.value;
        el.cacheMeta.textContent = `Auto-detected: ${hint.label} (${hint.repo})`;
      }
    }
  }

  function ingestFirmwareInfoLine(line) {
    // Typical device_info keys:
    // firmware_version : 0.99.1
    // firmware_origin_fork : Momentum
    // firmware_origin_git : https://github.com/Next-Flip/Momentum-Firmware
    // hardware_name : Flipper Zero
    // Some builds show banner like: "Flipper Zero (Momentum mntm-007)"
    const trimmed = line.trim();
    if (!trimmed) return;

    // Banner-style detection
    const banner = trimmed.match(/flipper.*\(([^)]+)\)/i);
    if (banner && !state.firmware.raw) {
      state.firmware.raw = banner[1].trim();
      // Try to extract a short name token
      const token = state.firmware.raw.split(/[\s,]+/).find(t => /mntm|momentum|unleashed|xtreme|xwf|rogue|dev|release/i.test(t));
      if (token) state.firmware.name = token;
    }

    const kv = trimmed.match(/^([a-zA-Z0-9_]+)\s*:\s*(.+)$/);
    if (!kv) return;
    const key = kv[1].toLowerCase();
    const val = kv[2].trim();

    if (key === 'firmware_origin_fork' || key === 'firmware_origin') {
      state.firmware.origin = val;
      if (!state.firmware.name) state.firmware.name = val;
    } else if (key === 'firmware_name') {
      state.firmware.name = val;
    } else if (key === 'firmware_version') {
      state.firmware.version = val;
    } else if (key === 'firmware_origin_git' || key === 'firmware_git_origin') {
      // Store in raw for hint matching
      state.firmware.raw = (state.firmware.raw + ' ' + val).trim();
      const repoMatch = val.match(/github\.com\/([^\/\s]+\/[^\/\s]+?)(?:\.git)?$/i);
      if (repoMatch) {
        // Attach a synthetic name/origin hint
        state.firmware.raw += ' ' + repoMatch[1];
      }
    } else if (key === 'firmware_build_date') {
      state.firmware.raw = (state.firmware.raw + ' ' + val).trim();
    }

    if (state.firmware.name || state.firmware.origin || state.firmware.version) {
      renderFirmware();
    }
  }

  // --------------------------- Line parsing / capture ---------------------------
  function handleLine(rawLine) {
    const line = rawLine.replace(/\x00/g, '').trimEnd();
    const trimmed = line.trim();
    if (trimmed.length === 0) {
      // blank line can delimit raw captures
      if (state.pendingRaw && state.pendingRaw.data.length > 0) {
        finalizeRawCapture();
      }
      return;
    }

    // Echo to console (skip noisy prompt-only lines?)
    log(line, 'log-rx');

    // Firmware info ingestion (safe any time)
    ingestFirmwareInfoLine(trimmed);

    // If not in RX mode, still allow passive detection? No, only when listening.
    if (state.rxMode === 'parsed') {
      parseParsedLine(trimmed);
      // In ir rx mode, Flipper may also emit RAW lines for undecodable signals.
      if (el.optCaptureRawInParsed && el.optCaptureRawInParsed.checked) {
        parseRawLine(trimmed);
      }
    } else if (state.rxMode === 'raw') {
      parseRawLine(trimmed);
    }
  }

  function parseParsedLine(line) {
    // Ignore obvious non-signal lines
    if (/^(>:|ir rx|ir_rx|\[|Press|Waiting|Reading)/i.test(line)) return;

    // Common patterns:
    // "Protocol: NECext, Address: 0x0F04, Command: 0xBB44"
    // "Protocol: NECext Address: 0x04 0x00 0x00 0x00 Command: 0x00 0x00 0x00 0x00"
    // "NECext, A:0x0F04, C:0xBB44"
    // "NECext, A:0x0F04, C:0xBB44 R"
    const hasProto = /(?:Protocol\s*[:=]|(?:^|\s)[A-Z]:0x|Addr(?:ess)?\s*[:=]|Cmd|Command\s*[:=])/i.test(line);
    if (!hasProto) return;

    // Extract protocol
    let protocol = null;
    const protoMatch = line.match(/Protocol\s*[:=]\s*([A-Za-z0-9_\-\/]+)/i) || line.match(/^([A-Za-z0-9_\-\/]{2,})\s*,\s*(?:A(?:ddr(?:ess)?)?|C(?:md|ommand)?)\s*[:=]/i);
    if (protoMatch) protocol = protoMatch[1].trim();

    // Extract address and command tokens
    const addr = extractValueToken(line, ['Address', 'Addr', 'A']);
    const cmd = extractValueToken(line, ['Command', 'Cmd', 'C']);
    if (!addr || !cmd) return;

    // Detect repeat marker R at the end (COM only). Any signal ending in R is ignored.
    const isRepeat = /\bR\b\s*$/i.test(line) || /\sR\s*$/i.test(line);
    if (isRepeat) {
      logSys('Ignored repeat signal (ends with R).');
      return;
    }

    // Normalize values (strip trailing R from token if stuck)
    const addrVal = normalizeValueToken(addr.value.replace(/\bR\b$/i, '').trim());
    const cmdVal = normalizeValueToken(cmd.value.replace(/\bR\b$/i, '').trim());
    if (!addrVal || !cmdVal) return;

    const signal = {
      id: state.nextId++,
      type: 'parsed',
      name: defaultSignalName(protocol, state.signals.length + 1),
      protocol: protocol || 'Unknown',
      address: addrVal.bytes, // 4 bytes little-endian
      command: cmdVal.bytes, // 4 bytes little-endian
      addressDisplay: addrVal.display,
      commandDisplay: cmdVal.display,
      repeat: false,
      rawLine: line,
    };

    addSignal(signal);
  }

  function extractValueToken(line, labels) {
    for (const label of labels) {
      // Match label followed by ":" or "=" then capture value until comma or next label or end
      // Allow "A:0x0F04" or "Address: 04 00 00 00"
      const re = new RegExp('(?:^|[\\s,])' + escapeRegExp(label) + '\\s*[:=]\\s*([^,]+?)(?=\\s*(?:,\\s*(?:Protocol|Address|Addr|Command|Cmd|A|C)\\s*[:=]|$))', 'i');
      const m = line.match(re);
      if (m) {
        let v = m[1].trim();
        // Trim trailing standalone R
        v = v.replace(/\s+R\s*$/i, '').trim();
        return { label, value: v };
      }
    }
    return null;
  }

  function escapeRegExp(s) { return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'); }

  function normalizeValueToken(token) {
    // token may be "0x0F04" or "0F 04 00 00" or "04 00 00 00" or "0x04 0x0F 0x00 0x00"
    const cleaned = token.trim();
    if (!cleaned) return null;

    // Split by whitespace
    const parts = cleaned.split(/\s+/).filter(Boolean);

    if (parts.length === 1) {
      // Single numeric value (big-endian semantic as displayed by Flipper COM)
      const n = parseIntAuto(parts[0]);
      if (!Number.isFinite(n) || n < 0) return null;
      // Convert integer to 4-byte little-endian
      const bytes = intToLe32Bytes(n);
      return { bytes, display: '0x' + n.toString(16).toUpperCase() };
    }

    // Multiple bytes. Could be "0x04 0x0F 0x00 0x00" or "04 0F 00 00"
    const byteVals = [];
    for (const p of parts) {
      const n = parseIntAuto(p);
      if (!Number.isFinite(n) || n < 0 || n > 255) {
        // maybe it's a single hex value without 0x and no spaces? handle above
        return null;
      }
      byteVals.push(n & 0xFF);
    }

    // If we got 1-4 bytes, decide endianness.
    // The sketch says COM output is big-endian (e.g. A:0x0F04) but stored little-endian (04 0F 00 00).
    // When COM prints bytes as separate values like "0x0F 0x04" that could be big-endian byte order.
    // But the most common Flipper CLI parsed output is "Address: 00 00 00 00" in some forms?
    // To be safe: if the original looked like a single 0xNNNN value we handled it.
    // If it looks like bytes, preserve as bytes in the order given? Actually Flipper file format stores
    // 4 bytes as "address: 04 0F 00 00" which is little-endian of the value.
    // Flipper's own CLI (ir rx) prints "Address: 04 0F 00 00" in some builds? Hmm.
    // But the sketch says "outputs parsed signals... in big endian..." - so COM shows big-endian.
    // That means byte sequence on COM would be big-endian (0F 04 00 00) for value 0x0F04.
    // We need to store as little-endian (04 0F 00 00). So reverse the meaningful bytes.
    // However safest approach: detect if they look like a LE file-style (already padded to 4 bytes)
    // vs a BE display. This is ambiguous. 

    // Heuristic: if exactly 4 bytes given, assume they are in the display order from COM (big-endian)
    // and convert to little-endian storage by reversing the byte order of the significant value.
    // But "04 0F 00 00" as LE of 0x0F04 is the same as reversing 0F 04 00 00.
    // We'll assume COM gives big-endian byte order for multi-byte values and flip to LE for storage.
    // EXCEPT when the value was a single integer (handled above).
    // Also handle the case where Flipper prints "00 00 0F 04" (big-endian padded) -> LE would be "04 0F 00 00".

    let bytes;
    if (byteVals.length === 4) {
      // Treat as big-endian 32-bit value as displayed, convert to LE bytes for storage.
      const n = ((byteVals[0] << 24) >>> 0) + (byteVals[1] << 16) + (byteVals[2] << 8) + byteVals[3];
      bytes = [n & 0xFF, (n >>> 8) & 0xFF, (n >>> 16) & 0xFF, (n >>> 24) & 0xFF];
    } else {
      // 1-3 bytes: treat as big-endian value, store as LE 32-bit
      let n = 0;
      for (const b of byteVals) n = (n * 256) + b;
      bytes = intToLe32Bytes(n);
    }

    return { bytes, display: cleaned };
  }

  function intToLe32Bytes(n) {
    // n is a non-negative integer (up to 32-bit)
    const v = Number(n) >>> 0;
    return [v & 0xFF, (v >>> 8) & 0xFF, (v >>> 16) & 0xFF, (v >>> 24) & 0xFF];
  }

  function defaultSignalName(protocol, index) {
    if (protocol && protocol !== 'Unknown') return `${protocol}_${String(index).padStart(2, '0')}`;
    return `Signal_${String(index).padStart(2, '0')}`;
  }

  // --------------------------- Raw capture ---------------------------
  function parseRawLine(line) {
    if (/^(>:|ir rx|ir_rx|\[|Press|Waiting|Reading)/i.test(line)) return;

    // Flipper raw header: "RAW, 123 samples:" (timings may follow on the same line)
    const rawHeader = line.match(/^RAW,\s*(\d+)\s+samples\s*:?\s*(.*)$/i);
    if (rawHeader) {
      // New raw signal starting: finalize any previous one first.
      if (state.pendingRaw && state.pendingRaw.data.length > 0) {
        finalizeRawCapture();
      }
      ensurePendingRaw();
      const expected = parseInt(rawHeader[1], 10);
      if (Number.isFinite(expected) && expected > 0) state.pendingRaw.expected = expected;
      const rest = (rawHeader[2] || '').trim();
      if (rest) {
        const restTokens = rest.match(/[-+]?\d+/g);
        if (restTokens && restTokens.length > 0) {
          for (const t of restTokens) {
            const n = parseInt(t, 10);
            if (Number.isFinite(n) && state.pendingRaw.data.length < MAX_RAW_TIMINGS) state.pendingRaw.data.push(Math.abs(n));
          }
          if (shouldFinalizeRaw()) finalizeRawCapture();
        }
      }
      return;
    }

    // Some builds print "Frequency: 38000" / "Duty cycle: 0.33" / "Timings:"
    const freqMatch = line.match(/frequency\s*[:=]\s*(\d+)/i);
    if (freqMatch) {
      ensurePendingRaw();
      state.pendingRaw.frequency = parseInt(freqMatch[1], 10) || RAW_FREQ;
      return;
    }
    const dutyMatch = line.match(/duty[_\s]*cycle\s*[:=]\s*([0-9.]+)/i);
    if (dutyMatch) {
      ensurePendingRaw();
      state.pendingRaw.duty_cycle = parseFloat(dutyMatch[1]) || RAW_DUTY;
      return;
    }

    // "Data:" / "Timings:" prefix (some builds)
    let dataLine = line;
    const dataPrefix = line.match(/^(?:Data|Timings?)\s*[:=]\s*(.*)$/i);
    if (dataPrefix) {
      dataLine = dataPrefix[1].trim();
    }

    // Extract integer timing values (microseconds)
    if (!/[-+]?\d/.test(dataLine)) return;
    const tokens = dataLine.match(/[-+]?\d+/g);
    if (!tokens || tokens.length === 0) return;

    // Ignore lines that look like parsed metadata
    if (/protocol|address|command|version|filetype/i.test(line) && !dataPrefix) return;
    // Ignore size/count lines
    if (/^size\s*[:=]\s*\d+$/i.test(line)) return;
    // Ignore small accidental numbers from prompts etc. but allow real raw bursts.
    // Be lenient when we are already inside a raw capture.
    const numericRatio = tokens.join('').length / dataLine.replace(/\s+/g, '').length;
    const inCapture = !!(state.pendingRaw && state.pendingRaw.data.length > 0);
    if (numericRatio < 0.5 && !dataPrefix && !inCapture) return;
    if (numericRatio < 0.2 && !dataPrefix) return;

    const values = [];
    for (const t of tokens) {
      const n = parseInt(t, 10);
      if (Number.isFinite(n)) {
        // Flipper raw .ir data uses positive microsecond durations.
        values.push(Math.abs(n));
      }
    }
    if (values.length === 0) return;

    ensurePendingRaw();
    // If we already have data and get a new explicit data-prefixed burst, finalize previous.
    if (state.pendingRaw.data.length > 0 && dataPrefix) {
      finalizeRawCapture();
      ensurePendingRaw();
    }

    for (const v of values) {
      if (state.pendingRaw.data.length < MAX_RAW_TIMINGS) {
        state.pendingRaw.data.push(v);
      }
    }

    // Finalize when we have reached the expected/max sample count.
    if (shouldFinalizeRaw()) {
      finalizeRawCapture();
    }
  }

  function shouldFinalizeRaw() {
    if (!state.pendingRaw || state.pendingRaw.data.length === 0) return false;
    if (state.pendingRaw.data.length >= MAX_RAW_TIMINGS) return true;
    if (Number.isFinite(state.pendingRaw.expected) && state.pendingRaw.expected > 0 && state.pendingRaw.data.length >= state.pendingRaw.expected) return true;
    return false;
  }

  function ensurePendingRaw() {
    if (!state.pendingRaw) {
      state.pendingRaw = {
        frequency: RAW_FREQ,
        duty_cycle: RAW_DUTY,
        data: [],
        expected: null,
      };
    }
  }

  function finalizeRawCapture() {
    if (!state.pendingRaw || state.pendingRaw.data.length === 0) {
      state.pendingRaw = null;
      return;
    }
    // If this capture is suspiciously tiny, it may be noise; still keep it but name accordingly.
    const signal = {
      id: state.nextId++,
      type: 'raw',
      name: `RAW_${String(state.signals.length + 1).padStart(2, '0')}`,
      frequency: state.pendingRaw.frequency || RAW_FREQ,
      duty_cycle: state.pendingRaw.duty_cycle || RAW_DUTY,
      data: state.pendingRaw.data.slice(),
    };
    state.pendingRaw = null;
    addSignal(signal);
  }

  // --------------------------- Signals UI ---------------------------
  function signalSignature(s) {
    if (s.type === 'parsed') {
      return `parsed|${s.protocol || ''}|${(s.address || []).join(',')}|${(s.command || []).join(',')}`;
    }
    return `raw|${s.frequency}|${s.duty_cycle}|${(s.data || []).join(',')}`;
  }

  function isDuplicateSignal(signal) {
    if (!el.optIgnoreDuplicates || !el.optIgnoreDuplicates.checked) return false;
    const sig = signalSignature(signal);
    return state.signals.some(existing => signalSignature(existing) === sig);
  }

  function addSignal(signal) {
    if (state.replace.capturingSession) {
      handleReplaceCandidate(signal);
      return;
    }
    if (isDuplicateSignal(signal)) {
      logSys(`Ignored duplicate ${signal.type} signal.`);
      return;
    }
    state.signals.push(signal);
    renderSignals();
    updatePreview();
    logOk(`Captured ${signal.type} signal: ${signal.name}${signal.type === 'parsed' ? ` (${signal.protocol} A:${signal.addressDisplay} C:${signal.commandDisplay})` : ` (${signal.data.length} samples)`}`);
  }

  function renderSignals() {
    el.signalCount.textContent = String(state.signals.length);
    el.btnDownloadIr.disabled = state.signals.length === 0;
    el.btnCopyIr.disabled = state.signals.length === 0;
    el.previewMeta.textContent = `${state.signals.length} signal${state.signals.length === 1 ? '' : 's'}`;

    if (state.signals.length === 0) {
      el.signalList.innerHTML = '<div class="empty-note" id="signalsEmpty">No signals captured yet. Connect, pick a mode, and press <em>Start listening</em>, then point a remote at your Flipper.</div>';
      return;
    }

    el.signalList.innerHTML = state.signals.map((s, idx) => signalCardHtml(s, idx, { context: 'capture', showInfo: true })).join('');
  }

  function renderImportSignals() {
    if (!el.importSignalList) return;
    const count = state.importSignals.length;
    if (el.importPreviewMeta) el.importPreviewMeta.textContent = `${count} signal${count === 1 ? '' : 's'}`;
    if (el.btnDownloadImportIr) el.btnDownloadImportIr.disabled = count === 0;
    if (el.btnCopyImportIr) el.btnCopyImportIr.disabled = count === 0;
    if (count === 0) {
      el.importSignalList.innerHTML = '<div class="empty-note" id="importSignalsEmpty">No .ir file loaded yet. Click <em>Import .ir file</em> to load one, or start a new empty file.</div>';
      return;
    }
    el.importSignalList.innerHTML = state.importSignals.map((s, idx) => signalCardHtml(s, idx, { context: 'import', showInfo: state.importShowInfo })).join('');
  }

  function signalCardHtml(s, idx, opts) {
    const o = Object.assign({ context: 'capture', showInfo: true }, opts || {});
    const safeName = escapeAttr(s.name);
    const ctxAttr = ` data-context="${escapeAttr(o.context)}"`;
    const infoStyle = o.showInfo ? '' : ' style="display:none"';

    if (s.type === 'parsed') {
      const proto = escapeHtml(s.protocol || 'Unknown');
      const addr = escapeHtml(formatBytesSpaced(s.address));
      const cmd = escapeHtml(formatBytesSpaced(s.command));
      const details = `${proto} &nbsp; addr: ${addr} &nbsp; cmd: ${cmd}`;
      const extraActions = o.context === 'import'
        ? `<button class="icon-btn replace" data-action="replace" data-id="${s.id}"${ctxAttr} title="Replace this signal by capturing a new one" aria-label="Replace signal">\u21bb</button>`
        : '';
      return `
        <div class="signal-card" data-id="${s.id}" data-context="${escapeAttr(o.context)}" draggable="true">
          <div class="signal-top">
            <div class="signal-name-wrap">
              <input class="signal-name" data-action="rename" data-id="${s.id}"${ctxAttr} value="${safeName}" spellcheck="false" />
              <div class="signal-meta"${infoStyle}>
                <span class="tag tag-parsed">Parsed</span>
                <span class="signal-detail">${details}</span>
              </div>
            </div>
            <div class="signal-actions">
              ${extraActions}
              <button class="icon-btn send" data-action="send" data-id="${s.id}"${ctxAttr} title="Send signal via Flipper (ir tx)" aria-label="Send signal">\u2197</button>
              <button class="drag-handle" data-action="drag" data-id="${s.id}"${ctxAttr} title="Drag to reorder" aria-label="Drag to reorder">\u22ee</button>
              <button class="icon-btn danger" data-action="delete" data-id="${s.id}"${ctxAttr} title="Delete" aria-label="Delete">\u2715</button>
            </div>
          </div>
        </div>`;
    }

    // raw
    const preview = (s.data || []).slice(0, 48).join(' ') + ((s.data || []).length > 48 ? ' \u2026' : '');
    const extraActions = o.context === 'import'
      ? `<button class="icon-btn replace" data-action="replace" data-id="${s.id}"${ctxAttr} title="Replace this signal by capturing a new one" aria-label="Replace signal">\u21bb</button>`
      : '';
    return `
      <div class="signal-card" data-id="${s.id}" data-context="${escapeAttr(o.context)}" draggable="true">
        <div class="signal-top">
          <div class="signal-name-wrap">
            <input class="signal-name" data-action="rename" data-id="${s.id}"${ctxAttr} value="${safeName}" spellcheck="false" />
            <div class="signal-meta"${infoStyle}>
              <span class="tag tag-raw">Raw</span>
              <span class="signal-detail">${Number(s.frequency) || RAW_FREQ} Hz &nbsp; duty ${Number(s.duty_cycle || RAW_DUTY).toFixed(6)} &nbsp; ${(s.data || []).length} samples</span>
            </div>
          </div>
          <div class="signal-actions">
            ${extraActions}
            <button class="icon-btn send" data-action="send" data-id="${s.id}"${ctxAttr} title="Send signal via Flipper (ir tx)" aria-label="Send signal">\u2197</button>
            <button class="drag-handle" data-action="drag" data-id="${s.id}"${ctxAttr} title="Drag to reorder" aria-label="Drag to reorder">\u22ee</button>
            <button class="icon-btn danger" data-action="delete" data-id="${s.id}"${ctxAttr} title="Delete" aria-label="Delete">\u2715</button>
          </div>
        </div>
        <pre class="signal-raw-preview"${infoStyle}>${escapeHtml(preview)}</pre>
      </div>`;
  }

  function formatBytesSpaced(bytes) {
    if (!bytes || !bytes.length) return '';
    return bytes.map(hexByte).join(' ');
  }

  function listForContext(context) {
    return context === 'import' ? state.importSignals : state.signals;
  }

  function findSignalIndex(id, context) {
    return listForContext(context).findIndex(s => s.id === id);
  }

  function deleteSignal(id, context) {
    const list = listForContext(context);
    const idx = findSignalIndex(id, context);
    if (idx < 0) return;
    list.splice(idx, 1);
    renderContext(context);
  }

  function moveSignalById(sourceId, targetId, placeAfter, context) {
    if (sourceId === targetId) return;
    const list = listForContext(context);
    const from = findSignalIndex(sourceId, context);
    const to = findSignalIndex(targetId, context);
    if (from < 0 || to < 0) return;
    const [item] = list.splice(from, 1);
    let insertAt = list.findIndex(s => s.id === targetId);
    if (insertAt < 0) insertAt = list.length;
    if (placeAfter) insertAt += 1;
    list.splice(insertAt, 0, item);
    renderContext(context);
  }

  function renameSignal(id, name, context) {
    const s = listForContext(context).find(x => x.id === id);
    if (!s) return;
    s.name = name;
    if (context === 'import') updateImportPreview();
    else updatePreview();
  }

  function clearSignals() {
    state.signals = [];
    renderSignals();
    updatePreview();
  }

  function clearImportSignals() {
    state.importSignals = [];
    renderImportSignals();
    updateImportPreview();
  }

  function renderContext(context) {
    if (context === 'import') {
      renderImportSignals();
      updateImportPreview();
    } else {
      renderSignals();
      updatePreview();
    }
  }

  // --------------------------- Transmit (ir tx) ---------------------------
  function leBytesToHexValue(bytes) {
    let v = 0;
    for (let i = 0; i < (bytes || []).length; i++) {
      v = (v + ((bytes[i] & 0xFF) * Math.pow(256, i))) >>> 0;
    }
    return v.toString(16).toUpperCase().padStart(4, '0');
  }

  function buildTxCommand(signal) {
    if (signal.type === 'parsed') {
      const proto = String(signal.protocol || '').trim();
      if (!proto || /\s/.test(proto)) throw new Error('Invalid protocol name for ir tx.');
      const addr = leBytesToHexValue(signal.address);
      const cmd = leBytesToHexValue(signal.command);
      return `ir tx ${proto} ${addr} ${cmd}`;
    }
    // Raw: ir tx RAW F:<frequency> DC:<duty_cycle_percent> <sample0> <sample1>...
    const freq = Math.round(Number(signal.frequency) || RAW_FREQ);
    const dutyPercent = Math.round((Number(signal.duty_cycle) || RAW_DUTY) * 100);
    const samples = (signal.data || []).slice(0, 512); // firmware MAX_TIMINGS_AMOUNT for tx
    if (samples.length === 0) throw new Error('Raw signal has no timing samples.');
    return `ir tx RAW F:${freq} DC:${dutyPercent} ${samples.join(' ')}`;
  }

  async function transmitSignal(id, context) {
    const signal = listForContext(context).find(s => s.id === id);
    if (!signal) return;
    if (!state.connected) {
      toast('Connect to Flipper first.', 'err');
      return;
    }
    if (state.txBusy) {
      toast('Already sending a signal.', 'err');
      return;
    }
    let cmd;
    try {
      cmd = buildTxCommand(signal);
    } catch (err) {
      toast(err.message, 'err');
      return;
    }

    state.txBusy = true;
    let wasListening = false;
    try {
      // IR cannot transmit while rx is active.
      if (state.rxMode) {
        wasListening = true;
        logSys('Stopping listening before transmitting…');
        await stopRx(true);
      }
      if (signal.type === 'raw' && signal.data.length > 512) {
        logSys(`Raw signal has ${signal.data.length} samples; firmware accepts max 512 for ir tx. Sending first 512.`);
      }
      await writeLine(cmd);
      logOk(`Sent "${signal.name}" via ir tx.`);
      toast(`Sent "${signal.name}"`, 'ok');
    } catch (err) {
      logErr('Transmit failed: ' + (err && err.message || err));
      toast('Transmit failed: ' + (err && err.message || err), 'err');
    } finally {
      state.txBusy = false;
      const resume = !el.optResumeAfterTx || el.optResumeAfterTx.checked;
      if (wasListening && resume && state.connected && !state.rxMode) {
        try {
          logSys('Resuming listening after transmit…');
          await startRx();
        } catch (_) { /* startRx logs errors */ }
      }
    }
  }

  // --------------------------- RX control ---------------------------
  async function startRx() {
    if (!state.connected) {
      toast('Connect to Flipper first.', 'err');
      return;
    }
    if (state.rxMode) return;
    const mode = getSelectedRxMode();
    const cmd = mode === 'raw' ? 'ir rx raw' : 'ir rx';
    try {
      await startRxMode(mode);
      toast(`Listening: ${cmd}`, 'ok');
    } catch (err) {
      logErr('Failed to start RX: ' + (err && err.message || err));
      toast('Failed to start listening: ' + (err && err.message || err), 'err');
    }
  }

  async function startRxMode(mode) {
    if (!state.connected) throw new Error('Connect to Flipper first.');
    if (state.rxMode) return state.rxMode;
    const m = mode === 'raw' ? 'raw' : 'parsed';
    const cmd = m === 'raw' ? 'ir rx raw' : 'ir rx';
    await writeLine(cmd);
    state.rxMode = m;
    state.pendingRaw = null;
    el.btnStartRx.disabled = true;
    el.btnStopRx.disabled = false;
    setConnStatus('ok', `Listening (${cmd})`);
    logOk(`Listening: ${cmd}`);
    return m;
  }

  async function stopRx(silent) {
    if (!state.connected) {
      state.rxMode = null;
      el.btnStartRx.disabled = !state.connected ? true : false;
      el.btnStopRx.disabled = true;
      return;
    }
    if (!state.rxMode && !silent) {
      // still send Ctrl-C just in case
    }
    try {
      await sendCtrlC();
    } catch (err) {
      if (!silent) logErr('Failed to send stop signal: ' + (err && err.message || err));
    }
    // Finalize any pending raw capture
    if (state.pendingRaw && state.pendingRaw.data.length > 0) {
      finalizeRawCapture();
    }
    state.pendingRaw = null;
    state.rxMode = null;
    el.btnStartRx.disabled = !state.connected;
    el.btnStopRx.disabled = true;
    if (state.connected) setConnStatus('ok', 'Connected');
    if (!silent) {
      logSys('Stopped listening.');
      toast('Stopped listening');
    }
  }

  // --------------------------- .ir builder / parser ---------------------------
  function buildHeaderCommentLines(text) {
    const raw = String(text || '').replace(/\r\n?/g, '\n');
    if (!raw.trim()) return [];
    return raw.split('\n').map(l => {
      const t = l.trim().replace(/^#\s?/, '');
      return t ? ('# ' + t) : '#';
    });
  }

  function buildIrFromSignals(signals, commentText) {
    const lines = [];
    lines.push('Filetype: IR signals file');
    lines.push('Version: 1');
    lines.push('#');
    for (const cLine of buildHeaderCommentLines(commentText)) {
      lines.push(cLine);
    }

    for (const s of signals) {
      lines.push('#');
      lines.push(`name: ${sanitizeSignalName(s.name)}`);
      if (s.type === 'parsed') {
        lines.push('type: parsed');
        lines.push(`protocol: ${s.protocol || 'Unknown'}`);
        lines.push(`address: ${formatBytesSpaced(padLeBytes(s.address))}`);
        lines.push(`command: ${formatBytesSpaced(padLeBytes(s.command))}`);
      } else {
        lines.push('type: raw');
        lines.push(`frequency: ${Number(s.frequency) || RAW_FREQ}`);
        lines.push(`duty_cycle: ${formatDuty(s.duty_cycle)}`);
        lines.push(`data: ${(s.data || []).map(v => Math.max(0, Math.round(Number(v) || 0))).join(' ')}`);
      }
    }

    return lines.join('\n') + '\n';
  }

  function padLeBytes(bytes) {
    const out = [];
    const src = Array.isArray(bytes) ? bytes : [];
    for (let i = 0; i < 4; i++) out.push((Number(src[i]) || 0) & 0xFF);
    return out;
  }

  function parseHexBytes(str) {
    const tokens = String(str || '').trim().split(/[\s,]+/).filter(Boolean);
    const vals = [];
    for (const t of tokens) {
      const n = parseIntAuto(t);
      if (!Number.isFinite(n) || n < 0) continue;
      vals.push(n & 0xFF);
    }
    return padLeBytes(vals);
  }

  function leBytesToDisplayHex(bytes) {
    const b = padLeBytes(bytes);
    const v = ((b[3] << 24) >>> 0) + (b[2] << 16) + (b[1] << 8) + b[0];
    return '0x' + (v >>> 0).toString(16).toUpperCase();
  }

  function parseIrFileContent(text) {
    const clean = String(text || '').replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
    const rawLines = clean.split('\n');
    const headerComments = [];
    const blocks = [];
    let current = null;
    let filetype = '';
    let sawBlockContent = false;

    const hasPayload = (b) => b && (b.type || b.protocol || b.address || b.command || b.data || b.frequency || b.duty_cycle);

    for (const raw of rawLines) {
      const line = raw.trim();
      if (!line) continue;

      if (line.startsWith('#')) {
        const body = line.slice(1).trim();
        if (!current && body) headerComments.push(body);
        continue;
      }

      const kv = line.match(/^([A-Za-z_]+)\s*:\s*(.*)$/);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      const val = kv[2].trim();

      if (key === 'filetype') {
        filetype = val;
        continue;
      }
      if (key === 'version') {
        continue;
      }

      if (key === 'name') {
        if (hasPayload(current)) {
          blocks.push(current);
          current = null;
        }
        if (!current) current = {};
        current.name = val;
        sawBlockContent = true;
        continue;
      }

      if (key === 'type') {
        if (current && current.type && hasPayload(current)) {
          blocks.push(current);
          current = {};
        }
        if (!current) current = {};
        current.type = val.toLowerCase();
        sawBlockContent = true;
        continue;
      }

      if (!current) {
        if (!sawBlockContent) continue;
        current = {};
      }
      current[key] = val;
      sawBlockContent = true;
    }
    if (hasPayload(current)) blocks.push(current);

    if (filetype && !/^ir signals file$/i.test(filetype)) {
      throw new Error(`Unsupported Filetype: "${filetype}" (expected "IR signals file").`);
    }

    const signals = [];
    let skipped = 0;
    blocks.forEach((b, idx) => {
      let type = (b.type || '').toLowerCase();
      if (type !== 'parsed' && type !== 'raw') {
        if (b.data !== undefined || b.frequency !== undefined) type = 'raw';
        else if (b.protocol !== undefined || b.address !== undefined || b.command !== undefined) type = 'parsed';
      }

      if (type === 'parsed') {
        const address = parseHexBytes(b.address);
        const command = parseHexBytes(b.command);
        const protocol = b.protocol ? String(b.protocol).trim() : 'Unknown';
        signals.push({
          id: state.importNextId++,
          type: 'parsed',
          name: (b.name && b.name.trim()) || defaultSignalName(protocol, signals.length + 1),
          protocol: protocol || 'Unknown',
          address,
          command,
          addressDisplay: leBytesToDisplayHex(address),
          commandDisplay: leBytesToDisplayHex(command),
          repeat: false,
        });
      } else if (type === 'raw') {
        const freq = parseInt(b.frequency || '', 10);
        const duty = parseFloat(b.duty_cycle || '');
        const data = String(b.data || '')
          .split(/[\s,]+/)
          .filter(Boolean)
          .map(v => Math.abs(Math.round(Number(v))))
          .filter(n => Number.isFinite(n));
        if (data.length === 0) {
          skipped++;
          return;
        }
        signals.push({
          id: state.importNextId++,
          type: 'raw',
          name: (b.name && b.name.trim()) || `RAW_${String(signals.length + 1).padStart(2, '0')}`,
          frequency: Number.isFinite(freq) && freq > 0 ? freq : RAW_FREQ,
          duty_cycle: Number.isFinite(duty) && duty > 0 ? duty : RAW_DUTY,
          data,
        });
      } else {
        skipped++;
      }
    });

    if (!filetype && signals.length === 0) {
      throw new Error('Not a Flipper .ir signals file (missing "Filetype: IR signals file" header).');
    }

    return { filetype, comments: headerComments.join('\n'), signals, skipped };
  }

  function sanitizeSignalName(name) {
    let n = String(name || '').trim();
    if (!n) n = 'Signal';
    // Flipper IR format allows printable ASCII; keep it simple and safe.
    n = n.replace(/[^\x20-\x7E]/g, '');
    n = n.replace(/[\r\n]/g, ' ').trim();
    return n || 'Signal';
  }

  function formatDuty(v) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return '0.330000';
    // Keep reasonable precision; Flipper examples show 6 decimals.
    return n.toFixed(6);
  }

  function buildIrContent() {
    return buildIrFromSignals(state.signals, el.irComment.value);
  }

  function buildImportIrContent() {
    return buildIrFromSignals(state.importSignals, el.importIrComment ? el.importIrComment.value : '');
  }

  function updatePreview() {
    el.irPreview.textContent = buildIrContent();
    el.previewMeta.textContent = `${state.signals.length} signal${state.signals.length === 1 ? '' : 's'}`;
  }

  function updateImportPreview() {
    if (el.importIrPreview) el.importIrPreview.textContent = buildImportIrContent();
    if (el.importPreviewMeta) {
      const n = state.importSignals.length;
      el.importPreviewMeta.textContent = `${n} signal${n === 1 ? '' : 's'}`;
    }
  }

  async function copyTextContent(content) {
    try {
      await navigator.clipboard.writeText(content);
      return true;
    } catch (err) {
      const ta = document.createElement('textarea');
      ta.value = content;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      document.body.appendChild(ta);
      ta.select();
      let ok = false;
      try {
        ok = document.execCommand('copy');
      } catch (_) {
        ok = false;
      }
      ta.remove();
      return ok;
    }
  }

  async function copyIr() {
    const ok = await copyTextContent(buildIrContent());
    if (ok) toast('Copied .ir to clipboard', 'ok');
    else toast('Copy failed. You can select the preview manually.', 'err');
  }

  function downloadIr() {
    if (state.signals.length === 0) {
      toast('No signals to save yet.', 'err');
      return;
    }
    const name = sanitizeFileName(el.irFileName.value) + '.ir';
    const content = buildIrContent();
    downloadBlob(name, content, 'text/plain;charset=utf-8');
    toast(`Downloaded ${name}`, 'ok');
  }

  function downloadImportIr() {
    if (state.importSignals.length === 0) {
      toast('No signals to save yet.', 'err');
      return;
    }
    const name = sanitizeFileName(el.importFileName.value || 'imported_remote') + '.ir';
    const content = buildImportIrContent();
    downloadBlob(name, content, 'text/plain;charset=utf-8');
    toast(`Downloaded ${name}`, 'ok');
  }

  async function copyImportIr() {
    const ok = await copyTextContent(buildImportIrContent());
    if (ok) toast('Copied .ir to clipboard', 'ok');
    else toast('Copy failed. You can select the preview manually.', 'err');
  }

  // --------------------------- Import .ir workflow ---------------------------
  function switchWorkspaceTab(tab) {
    const target = tab === 'import' ? 'import' : 'capture';
    state.activeTab = target;
    const isImport = target === 'import';
    if (el.tabCapture) {
      el.tabCapture.classList.toggle('active', !isImport);
      el.tabCapture.setAttribute('aria-selected', String(!isImport));
    }
    if (el.tabImport) {
      el.tabImport.classList.toggle('active', isImport);
      el.tabImport.setAttribute('aria-selected', String(isImport));
    }
    if (el.viewCapture) el.viewCapture.classList.toggle('hidden', isImport);
    if (el.viewImport) el.viewImport.classList.toggle('hidden', !isImport);
  }

  async function importIrFromFile(file) {
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseIrFileContent(text);
      if (state.importSignals.length > 0) {
        const ok = window.confirm(`Replace the ${state.importSignals.length} currently imported signal(s) with "${file.name}" (${parsed.signals.length} signals)?`);
        if (!ok) return;
      }
      state.importSignals = parsed.signals;
      if (el.importFileName) el.importFileName.value = inferNameFromFile(file.name);
      if (el.importIrComment) el.importIrComment.value = parsed.comments;
      state.importFileLabel = file.name;
      renderImportSignals();
      updateImportPreview();
      logOk(`Imported ${parsed.signals.length} signal(s) from ${file.name}${parsed.skipped ? ` (${parsed.skipped} skipped)` : ''}.`);
      let msg = `Imported ${parsed.signals.length} signal(s) from ${file.name}`;
      if (parsed.skipped) msg += ` (${parsed.skipped} skipped)`;
      toast(msg, 'ok');
    } catch (err) {
      logErr('Failed to import .ir file: ' + (err && err.message || err));
      toast('Import failed: ' + (err && err.message || err), 'err');
    }
  }

  // --------------------------- Replace signal workflow ---------------------------
  function describeSignalShort(s) {
    if (!s) return '';
    if (s.type === 'parsed') {
      return `Parsed · ${s.protocol || 'Unknown'} · addr ${formatBytesSpaced(padLeBytes(s.address))} · cmd ${formatBytesSpaced(padLeBytes(s.command))}`;
    }
    const samples = (s.data || []).length;
    const preview = (s.data || []).slice(0, 12).join(' ') + (samples > 12 ? ' …' : '');
    return `Raw · ${Number(s.frequency) || RAW_FREQ} Hz · duty ${formatDuty(s.duty_cycle)} · ${samples} samples (${preview})`;
  }

  function openReplaceModal(id) {
    const target = state.importSignals.find(s => s.id === id);
    if (!target) return;
    if (state.replace.active && state.replace.phase !== 'idle') {
      cleanupReplaceSession().then(() => openReplaceModal(id));
      return;
    }
    state.replace.active = true;
    state.replace.targetId = id;
    state.replace.mode = target.type === 'raw' ? 'raw' : 'parsed';
    state.replace.phase = 'idle';
    state.replace.candidate = null;
    state.replace.prevRxMode = state.rxMode;
    state.replace.capturingSession = false;
    state.replace.tookOverRx = false;

    document.querySelectorAll('input[name="replaceRxMode"]').forEach(r => {
      r.checked = (r.value === state.replace.mode);
    });

    el.replaceModal.classList.remove('hidden');
    el.replaceModal.setAttribute('aria-hidden', 'false');
    renderReplaceModal();
  }

  function renderReplaceModal() {
    if (!el.replaceModal) return;
    const r = state.replace;
    const target = state.importSignals.find(s => s.id === r.targetId);
    const modeRadios = document.querySelectorAll('input[name="replaceRxMode"]');
    const isIdle = r.phase === 'idle';
    const isCapturing = r.phase === 'capturing';
    const isReview = r.phase === 'review';
    const modeLabel = r.mode === 'raw' ? 'ir rx raw' : 'ir rx';

    modeRadios.forEach(radio => { radio.disabled = !isIdle; });
    if (el.replaceModeField) el.replaceModeField.style.display = isReview ? 'none' : '';

    if (r.phase === 'idle') {
      el.replaceModalTitle.textContent = target ? `Replace "${target.name}"` : 'Replace signal';
      el.replaceModalText.textContent = target
        ? `Currently: ${describeSignalShort(target)}. Choose ir rx (parsed) or ir rx raw and start capturing the replacement.`
        : 'Choose how to capture the replacement signal.';
      el.replaceStatus.innerHTML = `<div class="replace-info muted">Connect your Flipper via USB if you haven't already. Point the remote at the Flipper after capture starts.</div>`;
      el.replaceModalActions.innerHTML = `
        ${!state.connected ? '<button class="btn" type="button" data-replace-action="connect">Connect Flipper</button>' : ''}
        <button class="btn btn-primary" type="button" data-replace-action="start">Start capture</button>
        <button class="btn" type="button" data-replace-action="close">Cancel</button>`;
    } else if (isCapturing) {
      el.replaceModalTitle.textContent = `Listening (${modeLabel})`;
      el.replaceModalText.textContent = 'Point your remote at the Flipper and press the button you want to capture.';
      el.replaceStatus.innerHTML = `<div class="replace-listening"><span class="replace-dot"></span> Waiting for one ${r.mode === 'raw' ? 'raw' : 'parsed (or raw)'} signal via <span class="mono">${modeLabel}</span>…</div>`;
      el.replaceModalActions.innerHTML = `
        <button class="btn" type="button" data-replace-action="stop">Stop capture</button>
        <button class="btn btn-ghost" type="button" data-replace-action="close">Cancel</button>`;
    } else if (isReview && r.candidate) {
      const keepName = target ? sanitizeSignalName(target.name) : sanitizeSignalName(r.candidate.name);
      el.replaceModalTitle.textContent = 'Signal captured';
      el.replaceModalText.textContent = target
        ? `Replace "${target.name}" with the captured signal? The button name will stay "${keepName}".`
        : 'Replace with the captured signal?';
      el.replaceStatus.innerHTML = `
        <div class="replace-candidate">
          <div class="small muted" style="margin-bottom:4px;">Captured candidate:</div>
          <div class="mono small">${escapeHtml(describeSignalShort(r.candidate))}</div>
        </div>`;
      el.replaceModalActions.innerHTML = `
        <button class="btn btn-primary" type="button" data-replace-action="apply">Replace</button>
        <button class="btn" type="button" data-replace-action="retry">Try again</button>
        <button class="btn btn-ghost" type="button" data-replace-action="close">Cancel</button>`;
    }
  }

  async function beginReplaceCapture() {
    const r = state.replace;
    if (!state.connected) {
      toast('Connect to Flipper first.', 'err');
      renderReplaceModal();
      el.replaceStatus.innerHTML = '<div class="replace-info err-text">Not connected to Flipper. Connect on the Capture tab or via the top bar, then press Start capture.</div>';
      return;
    }
    const checked = document.querySelector('input[name="replaceRxMode"]:checked');
    if (checked) r.mode = checked.value === 'raw' ? 'raw' : 'parsed';

    try {
      r.phase = 'idle';
      r.capturingSession = false;
      r.tookOverRx = true;
      if (state.rxMode) await stopRx(true);
      state.pendingRaw = null;
      r.capturingSession = true;
      r.phase = 'capturing';
      r.candidate = null;
      await startRxMode(r.mode);
      renderReplaceModal();
    } catch (err) {
      r.capturingSession = false;
      r.phase = 'idle';
      renderReplaceModal();
      toast('Could not start capture: ' + (err && err.message || err), 'err');
    }
  }

  function handleReplaceCandidate(signal) {
    const r = state.replace;
    if (r.phase !== 'capturing' || r.candidate) return;
    r.candidate = signal;
    r.phase = 'review';
    // Stop hardware RX promptly; keep session guard active until restore/close.
    if (state.rxMode) {
      stopRx(true).then(() => {
        state.pendingRaw = null;
        if (state.replace.phase === 'review') renderReplaceModal();
      });
    } else {
      renderReplaceModal();
    }
    logOk(`Replacement candidate captured (${signal.type}).`);
  }

  async function cleanupReplaceSession() {
    const r = state.replace;
    const prevMode = r.prevRxMode;
    const tookOver = r.tookOverRx;
    r.capturingSession = false;
    r.tookOverRx = false;
    r.phase = 'idle';
    r.candidate = null;
    if (tookOver) {
      state.pendingRaw = null;
      if (state.connected && state.rxMode) {
        try { await stopRx(true); } catch (_) {}
      }
      state.pendingRaw = null;
      if (prevMode && state.connected) {
        try { await startRxMode(prevMode); } catch (_) {}
      }
    }
  }

  async function closeReplaceModal() {
    await cleanupReplaceSession();
    state.replace.active = false;
    state.replace.targetId = null;
    state.replace.prevRxMode = null;
    if (el.replaceModal) {
      el.replaceModal.classList.add('hidden');
      el.replaceModal.setAttribute('aria-hidden', 'true');
    }
  }

  function abortReplaceModalForDisconnect() {
    if (!state.replace.active && state.replace.phase === 'idle') return;
    state.replace.capturingSession = false;
    state.replace.active = false;
    state.replace.phase = 'idle';
    state.replace.candidate = null;
    state.replace.prevRxMode = null;
    state.replace.targetId = null;
    if (el.replaceModal) {
      el.replaceModal.classList.add('hidden');
      el.replaceModal.setAttribute('aria-hidden', 'true');
    }
  }

  async function applyReplaceCandidate() {
    const r = state.replace;
    if (!r.candidate) return;
    const idx = state.importSignals.findIndex(s => s.id === r.targetId);
    if (idx < 0) {
      toast('Original signal no longer exists.', 'err');
      await closeReplaceModal();
      return;
    }
    const old = state.importSignals[idx];
    const candidate = r.candidate;
    state.importSignals[idx] = Object.assign({}, candidate, {
      id: old.id,
      name: old.name,
      addressDisplay: candidate.addressDisplay || leBytesToDisplayHex(candidate.address),
      commandDisplay: candidate.commandDisplay || leBytesToDisplayHex(candidate.command),
    });
    renderImportSignals();
    updateImportPreview();
    await closeReplaceModal();
    toast(`Replaced "${old.name}"`, 'ok');
    logOk(`Replaced signal "${old.name}" in imported file.`);
  }

  // --------------------------- Protocol fetching ---------------------------
  function loadSettings() {
    try {
      const raw = localStorage.getItem(SETTINGS_KEY);
      if (!raw) return;
      const s = JSON.parse(raw);
      if (s && typeof s === 'object') {
        if (typeof s.fetchProtocols === 'boolean') el.optFetchProtocols.checked = s.fetchProtocols;
        if (typeof s.repoSelect === 'string') el.repoSelect.value = s.repoSelect;
        if (typeof s.customRepo === 'string') el.customRepoInput.value = s.customRepo;
        if (typeof s.repoRef === 'string') el.repoRef.value = s.repoRef;
        if (typeof s.ignoreDuplicates === 'boolean' && el.optIgnoreDuplicates) el.optIgnoreDuplicates.checked = s.ignoreDuplicates;
        if (typeof s.captureRawInParsed === 'boolean' && el.optCaptureRawInParsed) el.optCaptureRawInParsed.checked = s.captureRawInParsed;
        if (typeof s.resumeAfterTx === 'boolean' && el.optResumeAfterTx) el.optResumeAfterTx.checked = s.resumeAfterTx;
        if (typeof s.theme === 'string') state._savedTheme = s.theme;
      }
    } catch (_) {}
  }

  function saveSettings() {
    try {
      const s = {
        fetchProtocols: el.optFetchProtocols.checked,
        repoSelect: el.repoSelect.value,
        customRepo: el.customRepoInput.value,
        repoRef: el.repoRef.value,
        ignoreDuplicates: el.optIgnoreDuplicates ? el.optIgnoreDuplicates.checked : true,
        captureRawInParsed: el.optCaptureRawInParsed ? el.optCaptureRawInParsed.checked : true,
        resumeAfterTx: el.optResumeAfterTx ? el.optResumeAfterTx.checked : true,
        theme: document.documentElement.getAttribute('data-theme') || 'light',
      };
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(s));
    } catch (_) {}
  }

  function loadCacheFromStorage() {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return null;
      const data = JSON.parse(raw);
      if (!data || !Array.isArray(data.protocols)) return null;
      return data;
    } catch (_) {
      return null;
    }
  }

  function saveCacheToStorage(cache) {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(cache));
  }

  function setCacheMeta(cache) {
    if (!cache) {
      el.cacheMeta.textContent = 'No cache';
      return;
    }
    const count = Array.isArray(cache.protocols) ? cache.protocols.length : 0;
    el.cacheMeta.textContent = `${count} protocols cached · ${cache.repo || '?'} @ ${cache.ref || '?'} · ${cache.fetchedAt ? fmtDate(cache.fetchedAt) : 'unknown time'}`;
  }

  function renderProtocols(cache) {
    state.protocolCache = cache;
    setCacheMeta(cache);
    const protocols = cache && Array.isArray(cache.protocols) ? cache.protocols : [];
    el.protoCount.textContent = String(protocols.length);
    el.protoSource.textContent = cache ? `${cache.repo}@${cache.ref}` : '—';

    if (protocols.length === 0) {
      el.protoList.innerHTML = '<div class="empty-note">No protocols loaded yet. Enable the option and click <em>Fetch protocols</em>, or load a cached file.</div>';
      return;
    }

    // Sort by name
    const sorted = protocols.slice().sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
    el.protoList.innerHTML = sorted.map(p => `
      <div class="proto-item">
        <div class="proto-name">${escapeHtml(p.name || '(unknown)')}</div>
        <div class="proto-meta"><span>addr</span> ${escapeHtml(String(p.address_length ?? '?'))} bit</div>
        <div class="proto-meta"><span>cmd</span> ${escapeHtml(String(p.command_length ?? '?'))} bit</div>
      </div>
    `).join('');
  }

  async function fetchProtocols() {
    if (state.protocolFetchInFlight) return;
    const sel = getRepoSelection();
    if (!sel) {
      toast('Select a firmware repo (or connect so it can be auto-detected).', 'err');
      return;
    }
    const { repo, ref } = sel;
    const apiUrl = `https://api.github.com/repos/${repo}/git/trees/${encodeURIComponent(ref)}:lib/infrared/encoder_decoder?recursive=1`;
    logSys(`Fetching protocol index: ${repo}@${ref} …`);
    state.protocolFetchInFlight = true;
    el.btnFetchProtocols.disabled = true;
    el.btnFetchProtocols.textContent = 'Fetching…';
    el.cacheMeta.textContent = `Fetching ${repo}@${ref}…`;

    try {
      const index = await fetchJson(apiUrl);
      if (!index || !Array.isArray(index.tree)) {
        throw new Error('Unexpected GitHub API response (no tree).');
      }

      // Filter: ignore common folder and root files. Keep .c files in protocol folders.
      const candidates = index.tree.filter(item => {
        if (!item || item.type !== 'blob' || typeof item.path !== 'string') return false;
        const p = item.path;
        if (!p.endsWith('.c')) return false;
        if (p.startsWith('common/')) return false;
        if (!p.includes('/')) return false; // root file
        // prefer files matching infrared_protocol_*.c
        return /infrared_protocol_.*\.c$/i.test(p) || true;
      });

      // Deduplicate: sometimes there may be multiple .c files; prefer infrared_protocol_*.c
      const byDir = new Map();
      for (const item of candidates) {
        const dir = item.path.split('/')[0];
        const list = byDir.get(dir) || [];
        list.push(item);
        byDir.set(dir, list);
      }
      const picked = [];
      for (const [dir, list] of byDir.entries()) {
        list.sort((a, b) => scoreProtoFileName(a.path) - scoreProtoFileName(b.path));
        picked.push(list[0]);
      }

      logSys(`Found ${picked.length} protocol source files. Downloading & parsing…`);

      const protocols = [];
      const errors = [];
      // Fetch sequentially to be gentle on rate limits
      for (const item of picked) {
        try {
          let text;
          if (item.url) {
            // GitHub Git Blobs API returns base64-encoded content with embedded newlines.
            const blob = await fetchJson(item.url);
            if (!blob || typeof blob.content !== 'string') {
              throw new Error('Missing base64 content in blob response.');
            }
            const b64 = blob.content.replace(/\n/g, '');
            const binary = atob(b64);
            const bytes = Uint8Array.from(binary, ch => ch.charCodeAt(0));
            text = new TextDecoder().decode(bytes);
          } else {
            const rawUrl = `https://raw.githubusercontent.com/${repo}/${encodeURIComponent(ref)}/lib/infrared/encoder_decoder/${item.path.split('/').map(encodeURIComponent).join('/')}`;
            text = await fetchText(rawUrl);
          }
          const parsed = parseProtocolsFromC(text, item.path);
          for (const p of parsed) protocols.push(p);
        } catch (err) {
          errors.push(`${item.path}: ${err && err.message || err}`);
        }
      }

      // Deduplicate by name (keep first)
      const seen = new Set();
      const unique = [];
      for (const p of protocols) {
        const k = String(p.name || '').toLowerCase();
        if (!k || seen.has(k)) continue;
        seen.add(k);
        unique.push(p);
      }

      const cache = {
        repo,
        ref,
        fetchedAt: nowIso(),
        sourcePath: 'lib/infrared/encoder_decoder',
        protocols: unique,
      };
      saveCacheToStorage(cache);
      renderProtocols(cache);
      saveSettings();

      if (errors.length) {
        logErr(`Fetched with ${errors.length} file error(s). First: ${errors[0]}`);
      }
      logOk(`Loaded ${unique.length} protocols from ${repo}@${ref}.`);
      toast(`Loaded ${unique.length} protocols`, 'ok');
    } catch (err) {
      const msg = err && err.message || String(err);
      logErr('Protocol fetch failed: ' + msg);
      // Keep cache if any
      const cached = loadCacheFromStorage();
      if (cached) {
        logSys('Using previously cached protocols.');
        renderProtocols(cached);
        toast('Fetch failed; loaded cached protocols instead.', 'warn');
      } else {
        setCacheMeta(state.protocolCache);
        toast('Protocol fetch failed. If you are offline or rate-limited, import a cached JSON file.', 'err');
      }
    } finally {
      state.protocolFetchInFlight = false;
      el.btnFetchProtocols.disabled = false;
      el.btnFetchProtocols.textContent = 'Fetch protocols';
    }
  }

  function wipeCache() {
    if (!window.confirm('Wipe cached protocols from this browser?')) return;
    try {
      localStorage.removeItem(STORAGE_KEY);
    } catch (_) {}
    state.protocolCache = null;
    state.protocolFetchTriggered = false;
    renderProtocols(null);
    logSys('Cached protocols wiped.');
    toast('Protocol cache wiped', 'ok');
  }

  function scoreProtoFileName(path) {
    const base = path.split('/').pop() || path;
    if (/^infrared_protocol_.*\.c$/i.test(base)) return 0;
    if (/^infrared_encoder_.*\.c$/i.test(base)) return 1;
    if (/^infrared_decoder_.*\.c$/i.test(base)) return 2;
    return 5;
  }

  async function fetchJson(url) {
    const res = await fetch(url, {
      headers: { 'Accept': 'application/vnd.github+json' }
    });
    if (!res.ok) {
      const text = await res.text().catch(() => '');
      if (res.status === 403 && /rate limit/i.test(text)) {
        throw new Error('GitHub API rate limit hit. Try again later or import a cached file.');
      }
      throw new Error(`HTTP ${res.status} for ${url}`);
    }
    return await res.json();
  }

  async function fetchText(url) {
    const res = await fetch(url);
    if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
    return await res.text();
  }

  function parseProtocolsFromC(source, filePath) {
    // Look for InfraredProtocolVariant struct literals.
    // We capture the body and then extract name/address_length/command_length.
    const results = [];
    const re = /InfraredProtocolVariant\s+[a-zA-Z0-9_]*\s*=\s*\{([\s\S]*?)\};/g;
    let m;
    while ((m = re.exec(source)) !== null) {
      const body = m[1];
      const name = matchCString(body, 'name');
      const addr = matchInt(body, 'address_length');
      const cmd = matchInt(body, 'command_length');
      if (name && Number.isFinite(addr) && Number.isFinite(cmd)) {
        results.push({
          name: name,
          address_length: addr,
          command_length: cmd,
          source: filePath || '',
        });
      }
    }

    // Fallback: some files might use different naming; try looser match
    if (results.length === 0) {
      const name = matchCString(source, 'name');
      const addr = matchInt(source, 'address_length');
      const cmd = matchInt(source, 'command_length');
      if (name && Number.isFinite(addr) && Number.isFinite(cmd)) {
        results.push({ name, address_length: addr, command_length: cmd, source: filePath || '' });
      }
    }
    return results;
  }

  function matchCString(body, field) {
    const m = body.match(new RegExp('\\.' + escapeRegExp(field) + '\\s*=\\s*"([^"]+)"'));
    return m ? m[1].trim() : null;
  }

  function matchInt(body, field) {
    const m = body.match(new RegExp('\\.' + escapeRegExp(field) + '\\s*=\\s*([0-9]+)'));
    return m ? parseInt(m[1], 10) : NaN;
  }

  function exportCache() {
    const cache = state.protocolCache || loadCacheFromStorage();
    if (!cache || !Array.isArray(cache.protocols) || cache.protocols.length === 0) {
      toast('No protocol cache to export.', 'err');
      return;
    }
    const name = `flipper-ir-protocols-${(cache.repo || 'repo').replace(/[\/]/g, '_')}-${(cache.ref || 'ref')}.json`;
    downloadBlob(name, JSON.stringify(cache, null, 2), 'application/json;charset=utf-8');
    toast('Cache exported.', 'ok');
  }

  async function importCacheFile(file) {
    try {
      const text = await file.text();
      const data = JSON.parse(text);
      if (!data || !Array.isArray(data.protocols)) throw new Error('Invalid cache file (missing protocols array).');
      // light validation
      const cleaned = {
        repo: data.repo || 'imported',
        ref: data.ref || 'unknown',
        fetchedAt: data.fetchedAt || nowIso(),
        sourcePath: data.sourcePath || 'lib/infrared/encoder_decoder',
        protocols: data.protocols
          .filter(p => p && typeof p.name === 'string')
          .map(p => ({
            name: String(p.name),
            address_length: Number(p.address_length),
            command_length: Number(p.command_length),
            source: p.source || 'imported',
          })),
      };
      saveCacheToStorage(cleaned);
      renderProtocols(cleaned);
      logOk(`Imported ${cleaned.protocols.length} protocols from file.`);
      toast(`Imported ${cleaned.protocols.length} protocols`, 'ok');
    } catch (err) {
      logErr('Cache import failed: ' + (err && err.message || err));
      toast('Failed to import cache: ' + (err && err.message || err), 'err');
    }
  }

  function setupSignalListInteractions(listEl, context) {
    if (!listEl) return;

    listEl.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-action]');
      if (!btn) return;
      if (btn.tagName === 'INPUT') return;
      const action = btn.getAttribute('data-action');
      const id = Number(btn.getAttribute('data-id'));
      if (!Number.isFinite(id)) return;
      const ctx = btn.getAttribute('data-context') || context;
      if (action === 'delete') deleteSignal(id, ctx);
      else if (action === 'send') transmitSignal(id, ctx);
      else if (action === 'replace' && ctx === 'import') openReplaceModal(id);
    });

    let dragId = null;
    function clearDragClasses() {
      listEl.classList.remove('drag-active');
      listEl.querySelectorAll('.signal-card').forEach(c => c.classList.remove('dragging', 'drag-over-top', 'drag-over-bottom'));
    }

    listEl.addEventListener('dragstart', (e) => {
      const card = e.target.closest('.signal-card');
      if (!card) return;
      if (e.target.closest('input, button:not(.drag-handle), .icon-btn')) { e.preventDefault(); return; }
      dragId = Number(card.getAttribute('data-id'));
      card.classList.add('dragging');
      listEl.classList.add('drag-active');
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', String(dragId));
      }
    });

    listEl.addEventListener('dragover', (e) => {
      const isFileDrag = e.dataTransfer && Array.from(e.dataTransfer.types || []).includes('Files');
      if (isFileDrag) {
        if (context === 'import') {
          e.preventDefault();
          listEl.classList.add('file-drag-over');
          if (e.dataTransfer) e.dataTransfer.dropEffect = 'copy';
        }
        return;
      }
      const card = e.target.closest('.signal-card');
      if (!card || dragId == null) return;
      e.preventDefault();
      const rect = card.getBoundingClientRect();
      const after = (e.clientY - rect.top) > rect.height / 2;
      card.classList.toggle('drag-over-top', !after);
      card.classList.toggle('drag-over-bottom', after);
      if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
    });

    listEl.addEventListener('dragleave', (e) => {
      if (e.target === listEl) listEl.classList.remove('file-drag-over');
      const card = e.target.closest('.signal-card');
      if (card) card.classList.remove('drag-over-top', 'drag-over-bottom');
    });

    listEl.addEventListener('drop', (e) => {
      const files = e.dataTransfer && e.dataTransfer.files;
      if (files && files.length > 0) {
        e.preventDefault();
        clearDragClasses();
        listEl.classList.remove('file-drag-over');
        dragId = null;
        if (context === 'import') importIrFromFile(files[0]);
        return;
      }
      const card = e.target.closest('.signal-card');
      if (!card || dragId == null) { clearDragClasses(); dragId = null; return; }
      e.preventDefault();
      const targetId = Number(card.getAttribute('data-id'));
      const rect = card.getBoundingClientRect();
      const after = (e.clientY - rect.top) > rect.height / 2;
      clearDragClasses();
      if (Number.isFinite(targetId) && targetId !== dragId) moveSignalById(dragId, targetId, after, context);
      dragId = null;
    });

    listEl.addEventListener('dragend', () => { clearDragClasses(); dragId = null; listEl.classList.remove('file-drag-over'); });

    listEl.addEventListener('input', (e) => {
      const input = e.target.closest('input[data-action="rename"]');
      if (!input) return;
      const id = Number(input.getAttribute('data-id'));
      if (!Number.isFinite(id)) return;
      const ctx = input.getAttribute('data-context') || context;
      renameSignal(id, input.value, ctx);
    });

    listEl.addEventListener('keydown', (e) => {
      const input = e.target.closest('input[data-action="rename"]');
      if (!input) return;
      if (e.key === 'Enter') {
        e.preventDefault();
        input.blur();
      } else if (e.key === 'Escape') {
        e.preventDefault();
        const id = Number(input.getAttribute('data-id'));
        const ctx = input.getAttribute('data-context') || context;
        const s = listForContext(ctx).find(x => x.id === id);
        if (s) input.value = s.name;
        input.blur();
      }
    });
  }

  // --------------------------- Wiring ---------------------------
  function bindEvents() {
    el.btnConnect.addEventListener('click', connect);
    el.btnDisconnect.addEventListener('click', disconnect);
    if (el.btnImportConnect) el.btnImportConnect.addEventListener('click', connect);
    if (el.btnImportDisconnect) el.btnImportDisconnect.addEventListener('click', disconnect);

    el.btnStartRx.addEventListener('click', startRx);
    el.btnStopRx.addEventListener('click', () => stopRx(false));

    el.btnClearSignals.addEventListener('click', () => {
      clearSignals();
      toast('Cleared signals');
    });

    el.btnClearLog.addEventListener('click', () => {
      el.console.innerHTML = '';
      state.consoleLines = 0;
    });

    el.btnSendCmd.addEventListener('click', sendManualCommand);
    el.manualCmd.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') {
        e.preventDefault();
        sendManualCommand();
      }
    });

    setupSignalListInteractions(el.signalList, 'capture');
    setupSignalListInteractions(el.importSignalList, 'import');

    el.irFileName.addEventListener('input', () => { /* name used on download */ });
    el.irComment.addEventListener('input', updatePreview);
    el.btnDownloadIr.addEventListener('click', downloadIr);
    el.btnCopyIr.addEventListener('click', copyIr);

    // Workspace tabs
    if (el.tabCapture) el.tabCapture.addEventListener('click', () => switchWorkspaceTab('capture'));
    if (el.tabImport) el.tabImport.addEventListener('click', () => switchWorkspaceTab('import'));

    // Import / Edit .ir tab controls
    if (el.importIrInput) {
      el.importIrInput.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        if (file) await importIrFromFile(file);
        e.target.value = '';
      });
    }
    if (el.btnNewIr) {
      el.btnNewIr.addEventListener('click', () => {
        if (state.importSignals.length > 0 && !window.confirm('Start a new empty .ir file? Unsaved changes to the current imported signals will be lost.')) return;
        clearImportSignals();
        if (el.importFileName) el.importFileName.value = 'imported_remote';
        if (el.importIrComment) el.importIrComment.value = '';
        state.importFileLabel = '';
        updateImportPreview();
        toast('Started a new empty .ir file', 'ok');
      });
    }
    if (el.btnClearImportSignals) {
      el.btnClearImportSignals.addEventListener('click', () => {
        if (state.importSignals.length === 0) return;
        if (!window.confirm('Clear all signals from the imported list?')) return;
        clearImportSignals();
        toast('Cleared imported signals');
      });
    }
    if (el.importIrComment) el.importIrComment.addEventListener('input', updateImportPreview);
    if (el.btnDownloadImportIr) el.btnDownloadImportIr.addEventListener('click', downloadImportIr);
    if (el.btnCopyImportIr) el.btnCopyImportIr.addEventListener('click', copyImportIr);
    if (el.optShowImportInfo) {
      el.optShowImportInfo.checked = false;
      state.importShowInfo = false;
      el.optShowImportInfo.addEventListener('change', () => {
        state.importShowInfo = el.optShowImportInfo.checked;
        if (!el.importSignalList) return;
        el.importSignalList.querySelectorAll('.signal-meta, .signal-raw-preview').forEach(node => {
          node.style.display = state.importShowInfo ? '' : 'none';
        });
      });
    }

    // Replace signal modal controls
    if (el.replaceModalActions) {
      el.replaceModalActions.addEventListener('click', async (e) => {
        const btn = e.target.closest('[data-replace-action]');
        if (!btn) return;
        const act = btn.getAttribute('data-replace-action');
        if (act === 'start') await beginReplaceCapture();
        else if (act === 'connect') { await connect(); renderReplaceModal(); }
        else if (act === 'retry') {
          state.replace.candidate = null;
          await beginReplaceCapture();
        } else if (act === 'stop') {
          state.replace.phase = 'idle';
          state.replace.capturingSession = false;
          state.pendingRaw = null;
          if (state.connected && state.rxMode) await stopRx(true);
          state.pendingRaw = null;
          renderReplaceModal();
        } else if (act === 'apply') await applyReplaceCandidate();
        else if (act === 'close') await closeReplaceModal();
      });
    }
    if (el.btnCloseReplaceModal) el.btnCloseReplaceModal.addEventListener('click', () => { closeReplaceModal(); });
    if (el.replaceModalBackdrop) el.replaceModalBackdrop.addEventListener('click', () => { closeReplaceModal(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape' && el.replaceModal && !el.replaceModal.classList.contains('hidden')) {
        e.preventDefault();
        closeReplaceModal();
      }
    });

    // Theme toggle
    el.btnTheme.addEventListener('click', () => {
      const current = document.documentElement.getAttribute('data-theme') || 'light';
      applyTheme(current === 'dark' ? 'light' : 'dark', true);
      saveSettings();
    });

    el.optIgnoreDuplicates.addEventListener('change', saveSettings);
    if (el.optCaptureRawInParsed) el.optCaptureRawInParsed.addEventListener('change', saveSettings);
    if (el.optResumeAfterTx) el.optResumeAfterTx.addEventListener('change', saveSettings);

    function syncCaptureToggles() {
      const mode = getSelectedRxMode();
      if (el.wrapCaptureRawInParsed) el.wrapCaptureRawInParsed.style.display = (mode === 'parsed') ? '' : 'none';
    }
    document.querySelectorAll('input[name="rxMode"]').forEach(r => r.addEventListener('change', syncCaptureToggles));
    syncCaptureToggles();

    // Protocol options
    el.optFetchProtocols.addEventListener('change', () => {
      saveSettings();
      if (el.optFetchProtocols.checked) {
        if (state.firmwareReady && state.connected) {
          // Manually switched on while the Flipper is already connected: fetch immediately.
          triggerProtocolFetch('switch turned on');
        } else {
          logSys('Protocol fetching enabled. Waiting until Flipper firmware is determined…');
        }
      } else {
        state.protocolFetchTriggered = false;
        logSys('Protocol fetching disabled.');
      }
    });
    el.repoSelect.addEventListener('change', () => {
      const custom = el.repoSelect.value === 'custom';
      el.customRepoField.style.display = custom ? '' : 'none';
      saveSettings();
      // If auto, update hint
      if (el.repoSelect.value === 'auto') {
        const hint = detectFirmwareHint();
        if (hint) {
          el.repoRef.value = hint.ref || el.repoRef.value;
          el.cacheMeta.textContent = `Auto-detected: ${hint.label} (${hint.repo})`;
        } else {
          el.cacheMeta.textContent = state.protocolCache ? el.cacheMeta.textContent : 'Auto-detect needs a connected Flipper (or pick a repo).';
        }
      }
    });
    el.customRepoInput.addEventListener('input', saveSettings);
    el.repoRef.addEventListener('input', saveSettings);

    el.btnFetchProtocols.addEventListener('click', fetchProtocols);
    el.btnLoadCache.addEventListener('click', () => {
      const cache = loadCacheFromStorage();
      if (!cache) { toast('No cached protocols found.', 'err'); return; }
      renderProtocols(cache);
      logSys(`Loaded cached protocols (${cache.protocols.length}) from ${cache.repo}@${cache.ref}.`);
      toast('Loaded cached protocols', 'ok');
    });
    el.btnExportCache.addEventListener('click', exportCache);
    el.btnWipeCache.addEventListener('click', wipeCache);
    el.importCacheInput.addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      if (file) await importCacheFile(file);
      e.target.value = '';
    });

    // Warn on unload while connected/listening
    window.addEventListener('beforeunload', (e) => {
      if (state.connected && state.rxMode) {
        e.preventDefault();
        e.returnValue = '';
      }
    });
  }

  async function sendManualCommand() {
    const cmd = el.manualCmd.value.trim();
    if (!cmd) return;
    if (!state.connected) { toast('Not connected.', 'err'); return; }
    try {
      await writeLine(cmd);
      el.manualCmd.value = '';
    } catch (err) {
      logErr('Send failed: ' + (err && err.message || err));
      toast('Failed to send command.', 'err');
    }
  }

  function init() {
    loadSettings();
    initTheme();
    checkSupport();
    bindEvents();

    // Load cache if present
    const cache = loadCacheFromStorage();
    if (cache) renderProtocols(cache);
    else renderProtocols(null);

    // Custom repo field visibility
    el.customRepoField.style.display = el.repoSelect.value === 'custom' ? '' : 'none';

    updatePreview();
    renderImportSignals();
    updateImportPreview();
    logSys('Ready. Connect your Flipper Zero over USB to begin.');
    logSys('Tip: "ir rx" is the default (parsed). Use "ir rx raw" for devices that do not decode cleanly.');
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }

})();


