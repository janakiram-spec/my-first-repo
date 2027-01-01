import './style.css';
import { Capacitor } from '@capacitor/core';
import { BleClient, numbersToDataView } from '@capacitor-community/bluetooth-le';

// ---------- CONSTANTS & KNOWN SMARTWATCH UUIDS ----------
const STANDARD_UUIDS = {
  HEART_RATE_SERVICE: '0000180d-0000-1000-8000-00805f9b34fb',
  HEART_RATE_MEASUREMENT: '00002a37-0000-1000-8000-00805f9b34fb',
  BATTERY_SERVICE: '0000180f-0000-1000-8000-00805f9b34fb',
  BATTERY_LEVEL: '00002a19-0000-1000-8000-00805f9b34fb',
  DEVICE_INFO: '0000180a-0000-1000-8000-00805f9b34fb',
};

// Optional services for Web Bluetooth fallback (Native Android scans ALL automatically)
const WEB_OPTIONAL_SERVICES = [
  'heart_rate',
  'battery_service',
  'device_information',
  0xfeea, // Da Fit / MOY / Urban Pro series
  0xfee7, // WeChat / OEM Fitness
  0xfff0, // Generic OEM UART
  0xffa0, // Generic Health
  0x1826, // Fitness Machine
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e', // Nordic UART
  '0000feea-0000-1000-8000-00805f9b34fb',
  '00010203-0405-0607-0809-0a0b0c0d1910', // FitCloudPro
];

const WATCH_NAME_HINTS = ['urban', 'pro', 'watch', 'dafit', 'fit', 'moy', 'gt', 'band', 'smart'];

const STORAGE_KEYS = {
  GOAL: 'urbanfit_step_goal',
  WORKOUTS: 'urbanfit_workouts_v1',
  LAST_DEVICE: 'urbanfit_last_device',
  TODAY_STATS: 'urbanfit_today_stats',
};

// ---------- APP STATE ----------
const isNative = Capacitor.isNativePlatform();

const state = {
  connected: false,
  demoMode: false,
  bleInitialized: false,
  scanning: false,
  deviceId: null,
  deviceName: '',
  services: [],
  discoveredDevices: new Map(),
  stepsGoal: Number(localStorage.getItem(STORAGE_KEYS.GOAL)) || 8000,
  steps: 0,
  kcal: 0,
  distKm: 0,
  activeMin: 0,
  bpm: null,
  hrHistory: [],
  hrMin: null,
  hrMax: null,
  spo2: null,
  battery: null,
  protocolName: 'Ready',
  demoTimer: null,
  workout: {
    active: false,
    paused: false,
    type: 'Walking',
    elapsedSec: 0,
    startSteps: 0,
    steps: 0,
    kcal: 0,
    distKm: 0,
    bpmSamples: [],
    peakBpm: 0,
    timerId: null,
  },
  workouts: JSON.parse(localStorage.getItem(STORAGE_KEYS.WORKOUTS) || '[]'),
};

// Restore today's stats if same calendar date
(function loadTodayStats() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.TODAY_STATS) || 'null');
    const todayKey = new Date().toISOString().slice(0, 10);
    if (saved && saved.date === todayKey) {
      state.steps = saved.steps || 0;
      state.kcal = saved.kcal || 0;
      state.distKm = saved.distKm || 0;
      state.activeMin = saved.activeMin || 0;
    }
  } catch {}
})();

function saveTodayStats() {
  const todayKey = new Date().toISOString().slice(0, 10);
  localStorage.setItem(STORAGE_KEYS.TODAY_STATS, JSON.stringify({
    date: todayKey,
    steps: state.steps,
    kcal: state.kcal,
    distKm: state.distKm,
    activeMin: state.activeMin,
  }));
}

// ---------- DOM HELPERS ----------
const $ = (id) => document.getElementById(id);

function showToast(msg) {
  const el = $('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(showToast._t);
  showToast._t = setTimeout(() => el.classList.remove('show'), 2600);
}

function logConsole(msg, type = 'rx') {
  const box = $('packetConsole');
  const line = document.createElement('div');
  line.className = `log-line ${type === 'tx' ? 'log-tx' : type === 'err' ? 'log-err' : ''}`;
  const ts = new Date().toTimeString().slice(0, 8);
  line.innerHTML = `<span class="log-time">[${ts}]</span>${escapeHtml(msg)}`;
  box.appendChild(line);
  while (box.children.length > 120) box.removeChild(box.firstChild);
  box.scrollTop = box.scrollHeight;
}

function escapeHtml(str) {
  return String(str).replace(/[&<>"']/g, (m) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;'
  }[m]));
}

function dataViewToHex(dv) {
  const out = [];
  for (let i = 0; i < dv.byteLength; i++) {
    out.push(dv.getUint8(i).toString(16).padStart(2, '0').toUpperCase());
  }
  return out.join(' ');
}

function parseHexInput(str) {
  const clean = str.trim().replace(/0x/gi, '').replace(/[^0-9a-fA-F]/g, ' ');
  const tokens = clean.split(/\s+/).filter(Boolean);
  if (!tokens.length) return [];
  const bytes = [];
  for (const tok of tokens) {
    if (tok.length <= 2) {
      bytes.push(parseInt(tok, 16));
    } else {
      for (let i = 0; i < tok.length; i += 2) {
        bytes.push(parseInt(tok.slice(i, i + 2), 16));
      }
    }
  }
  return bytes.filter((n) => !Number.isNaN(n) && n >= 0 && n <= 255);
}

// ---------- UI RENDERING ----------
function updateConnectionUI() {
  const dot = $('connDot');
  const txt = $('connText');
  const hdrBtn = $('headerConnectBtn');
  const discBtn = $('disconnectBleBtn');

  dot.className = 'dot';
  if (state.connected) {
    dot.classList.add('connected');
    txt.textContent = state.deviceName || 'Urban Pro Connected';
    hdrBtn.textContent = 'BLE Lab';
    discBtn.classList.remove('hidden');
  } else if (state.demoMode) {
    dot.classList.add('demo');
    txt.textContent = 'Demo Simulator';
    hdrBtn.textContent = 'Connect';
    discBtn.classList.add('hidden');
  } else if (state.scanning) {
    dot.classList.add('scanning');
    txt.textContent = 'Scanning BLE...';
    hdrBtn.textContent = 'Scanning';
    discBtn.classList.add('hidden');
  } else {
    txt.textContent = 'Disconnected';
    hdrBtn.textContent = 'Connect';
    discBtn.classList.add('hidden');
  }
}

function getHrZone(bpm) {
  if (!bpm) return { name: 'Idle', color: '#94a3b8' };
  if (bpm < 70) return { name: 'Resting', color: '#38bdf8' };
  if (bpm < 105) return { name: 'Warm Up', color: '#10b981' };
  if (bpm < 135) return { name: 'Fat Burn', color: '#f59e0b' };
  if (bpm < 160) return { name: 'Cardio', color: '#fb7185' };
  return { name: 'Peak', color: '#f43f5e' };
}

function renderDashboard() {
  $('todayDateLabel').textContent = new Date().toLocaleDateString(undefined, {
    weekday: 'short', month: 'short', day: 'numeric'
  });
  $('goalLabel').textContent = state.stepsGoal.toLocaleString();
  $('stepsValue').textContent = Math.round(state.steps).toLocaleString();

  const pct = Math.min(100, Math.round((state.steps / Math.max(1, state.stepsGoal)) * 100));
  $('stepsPct').textContent = `${pct}%`;
  const circumference = 2 * Math.PI * 74;
  $('stepsRingFill').style.strokeDashoffset = String(circumference * (1 - pct / 100));

  $('kcalValue').textContent = `${Math.round(state.kcal)} kcal`;
  $('kcalBar').style.width = `${Math.min(100, (state.kcal / 500) * 100)}%`;

  $('distValue').textContent = `${state.distKm.toFixed(2)} km`;
  $('distBar').style.width = `${Math.min(100, (state.distKm / 6) * 100)}%`;

  $('activeMinValue').textContent = `${Math.round(state.activeMin)} min`;
  $('activeMinBar').style.width = `${Math.min(100, (state.activeMin / 45) * 100)}%`;

  $('hrValue').textContent = state.bpm ? String(state.bpm) : '--';
  const zone = getHrZone(state.bpm);
  const zb = $('hrZoneBadge');
  zb.textContent = zone.name;
  zb.style.color = zone.color;

  $('hrMin').textContent = state.hrMin ? `${state.hrMin}` : '--';
  $('hrMax').textContent = state.hrMax ? `${state.hrMax}` : '--';

  $('spo2Value').textContent = state.spo2 ? `${state.spo2}%` : '--%';
  $('rhrValue').textContent = state.hrMin ? `${Math.max(52, state.hrMin)} bpm` : '-- bpm';
  $('batteryValue').textContent = state.battery !== null ? `${state.battery}%` : '--%';
  $('batterySub').textContent = state.connected ? state.deviceName : state.demoMode ? 'Simulated Watch' : 'Not Connected';

  $('engineValue').textContent = isNative ? 'Native Android' : 'Web Bluetooth';
  $('protocolSub').textContent = state.protocolName;

  drawHrChart();
}

function drawHrChart() {
  const canvas = $('hrChart');
  const dpr = window.devicePixelRatio || 1;
  const w = canvas.clientWidth || 300;
  const h = 96;
  if (canvas.width !== w * dpr || canvas.height !== h * dpr) {
    canvas.width = w * dpr;
    canvas.height = h * dpr;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, w, h);

  // Subtle horizontal grid lines
  ctx.strokeStyle = 'rgba(148, 163, 184, 0.12)';
  ctx.lineWidth = 1;
  for (let y = 24; y < h; y += 24) {
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }

  const pts = state.hrHistory;
  if (pts.length < 2) {
    ctx.fillStyle = '#64748b';
    ctx.font = '12px sans-serif';
    ctx.fillText('Waiting for live heart rate stream...', 12, 52);
    return;
  }

  const minV = Math.min(55, ...pts) - 5;
  const maxV = Math.max(120, ...pts) + 5;
  const stepX = w / Math.max(1, pts.length - 1);

  const grad = ctx.createLinearGradient(0, 0, 0, h);
  grad.addColorStop(0, 'rgba(244, 63, 94, 0.35)');
  grad.addColorStop(1, 'rgba(244, 63, 94, 0.0)');

  ctx.beginPath();
  pts.forEach((v, i) => {
    const x = i * stepX;
    const y = h - ((v - minV) / (maxV - minV)) * (h - 18) - 9;
    if (i === 0) ctx.moveTo(x, y);
    else ctx.lineTo(x, y);
  });
  ctx.strokeStyle = '#f43f5e';
  ctx.lineWidth = 2.4;
  ctx.stroke();

  ctx.lineTo(w, h);
  ctx.lineTo(0, h);
  ctx.closePath();
  ctx.fillStyle = grad;
  ctx.fill();
}

function recordBpm(bpm) {
  if (!bpm || bpm < 30 || bpm > 230) return;
  state.bpm = Math.round(bpm);
  state.hrHistory.push(state.bpm);
  if (state.hrHistory.length > 40) state.hrHistory.shift();
  state.hrMin = state.hrMin === null ? state.bpm : Math.min(state.hrMin, state.bpm);
  state.hrMax = state.hrMax === null ? state.bpm : Math.max(state.hrMax, state.bpm);

  if (state.workout.active && !state.workout.paused) {
    state.workout.bpmSamples.push(state.bpm);
    state.workout.peakBpm = Math.max(state.workout.peakBpm, state.bpm);
    renderWorkout();
  }
  renderDashboard();
}

function addSteps(delta) {
  if (delta <= 0) return;
  state.steps += delta;
  state.distKm = +(state.steps * 0.00076).toFixed(2);
  state.kcal = Math.round(state.steps * 0.042);
  state.activeMin = Math.round(state.steps / 100);
  saveTodayStats();

  if (state.workout.active && !state.workout.paused) {
    state.workout.steps += delta;
    state.workout.distKm = +(state.workout.steps * 0.00078).toFixed(2);
    const mult = state.workout.type === 'Running' ? 0.065 : state.workout.type === 'HIIT / Gym' ? 0.07 : 0.045;
    state.workout.kcal = Math.round(state.workout.steps * mult + (state.workout.elapsedSec / 60) * 3.5);
    renderWorkout();
  }
  renderDashboard();
}

// ---------- NATIVE BLE & WEB FALLBACK ENGINE ----------
async function ensureBleInit() {
  if (state.bleInitialized) return true;
  try {
    await BleClient.initialize({ androidNeverForLocation: false });
    state.bleInitialized = true;
    if (isNative) {
      try {
        const enabled = await BleClient.isEnabled();
        if (!enabled) {
          await BleClient.requestEnable();
        }
      } catch (e) {
        logConsole(`Bluetooth enable check: ${e.message || e}`, 'err');
      }
    }
    return true;
  } catch (err) {
    logConsole(`BLE init failed: ${err.message || err}`, 'err');
    showToast('Enable Bluetooth & Nearby Devices permission');
    return false;
  }
}

function isLikelyWatch(name) {
  if (!name) return false;
  const low = name.toLowerCase();
  return WATCH_NAME_HINTS.some((h) => low.includes(h));
}

function renderDeviceList() {
  const container = $('deviceList');
  const showUnnamed = $('showUnnamedToggle').checked;
  const items = Array.from(state.discoveredDevices.values())
    .filter((d) => showUnnamed || (d.name && d.name.trim().length > 0))
    .sort((a, b) => {
      const aMatch = isLikelyWatch(a.name) ? 1 : 0;
      const bMatch = isLikelyWatch(b.name) ? 1 : 0;
      if (aMatch !== bMatch) return bMatch - aMatch;
      return (b.rssi || -100) - (a.rssi || -100);
    });

  if (!items.length) {
    container.innerHTML = '';
    return;
  }

  container.innerHTML = items.map((d) => {
    const match = isLikelyWatch(d.name);
    const label = d.name || 'Unnamed BLE Device';
    const rssi = typeof d.rssi === 'number' ? `${d.rssi} dBm` : 'BLE';
    return `
      <div class="device-item ${match ? 'watch-match' : ''}">
        <div>
          <div class="device-name">${escapeHtml(label)} ${match ? '★' : ''}</div>
          <div class="device-sub">${escapeHtml(d.deviceId)} · ${rssi}</div>
        </div>
        <button class="primary-btn small connect-dev-btn" data-id="${escapeHtml(d.deviceId)}" data-name="${escapeHtml(label)}" type="button">Pair</button>
      </div>
    `;
  }).join('');

  container.querySelectorAll('.connect-dev-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      connectToDevice(btn.dataset.id, btn.dataset.name);
    });
  });
}

async function startScan() {
  if (state.demoMode) toggleDemoMode(false);
  const ok = await ensureBleInit();
  if (!ok) return;

  if (!isNative) {
    // Web Bluetooth chooser fallback
    try {
      state.scanning = true;
      updateConnectionUI();
      logConsole('Opening browser Bluetooth device picker...', 'tx');
      const device = await BleClient.requestDevice({
        optionalServices: WEB_OPTIONAL_SERVICES,
      });
      state.scanning = false;
      updateConnectionUI();
      if (device && device.deviceId) {
        await connectToDevice(device.deviceId, device.name || 'Urban Pro Watch');
      }
    } catch (err) {
      state.scanning = false;
      updateConnectionUI();
      logConsole(`Web scan cancelled/failed: ${err.message || err}`, 'err');
    }
    return;
  }

  // Native Android BLE live radar scan
  try {
    if (state.scanning) {
      await BleClient.stopLEScan();
      state.scanning = false;
      $('scanBleBtn').textContent = 'Scan Nearby';
      updateConnectionUI();
      return;
    }

    state.discoveredDevices.clear();
    renderDeviceList();
    state.scanning = true;
    $('scanBleBtn').textContent = 'Stop Scan';
    $('scanStatusText').textContent = 'Scanning nearby BLE devices for 12 seconds... Keep watch screen awake.';
    updateConnectionUI();
    logConsole('Started Native Android BLE scan...', 'tx');

    await BleClient.requestLEScan({ allowDuplicates: false }, (result) => {
      const dev = result.device;
      if (!dev || !dev.deviceId) return;
      const name = result.localName || dev.name || '';
      state.discoveredDevices.set(dev.deviceId, {
        deviceId: dev.deviceId,
        name,
        rssi: result.rssi,
        uuids: result.uuids || [],
      });
      renderDeviceList();
    });

    clearTimeout(startScan._stopT);
    startScan._stopT = setTimeout(async () => {
      if (!state.scanning) return;
      try { await BleClient.stopLEScan(); } catch {}
      state.scanning = false;
      $('scanBleBtn').textContent = 'Scan Nearby';
      $('scanStatusText').textContent = `Scan complete — found ${state.discoveredDevices.size} BLE device(s). Tap Pair on your Urban Pro.`;
      updateConnectionUI();
      logConsole(`Scan finished (${state.discoveredDevices.size} devices found).`, 'tx');
    }, 12000);
  } catch (err) {
    state.scanning = false;
    $('scanBleBtn').textContent = 'Scan Nearby';
    updateConnectionUI();
    logConsole(`Native scan error: ${err.message || err}`, 'err');
    showToast('Scan failed — check Bluetooth & Location permissions');
  }
}

async function connectToDevice(deviceId, name) {
  try {
    if (state.scanning && isNative) {
      try { await BleClient.stopLEScan(); } catch {}
      state.scanning = false;
      $('scanBleBtn').textContent = 'Scan Nearby';
    }

    logConsole(`Connecting to ${name} (${deviceId})...`, 'tx');
    showToast(`Connecting to ${name}...`);

    await BleClient.connect(deviceId, (disconnectedId) => {
      logConsole(`Watch disconnected: ${disconnectedId}`, 'err');
      state.connected = false;
      state.protocolName = 'Disconnected';
      updateConnectionUI();
      renderDashboard();
      showToast('Watch disconnected');
    });

    state.connected = true;
    state.deviceId = deviceId;
    state.deviceName = name || 'Urban Pro Watch';
    localStorage.setItem(STORAGE_KEYS.LAST_DEVICE, JSON.stringify({ deviceId, name: state.deviceName }));
    updateConnectionUI();

    // Small settle delay for OEM watch GATT table discovery
    await new Promise((r) => setTimeout(r, 600));
    await inspectAndSubscribeGatt(deviceId);
    showToast(`Connected to ${state.deviceName}`);
  } catch (err) {
    state.connected = false;
    updateConnectionUI();
    logConsole(`Connect error: ${err.message || err}`, 'err');
    showToast('Connection failed — keep watch close & retry');
  }
}

async function disconnectDevice() {
  if (!state.deviceId) return;
  try {
    await BleClient.disconnect(state.deviceId);
  } catch (e) {
    logConsole(`Disconnect note: ${e.message || e}`, 'err');
  }
  state.connected = false;
  state.services = [];
  state.protocolName = 'Disconnected';
  updateConnectionUI();
  renderDashboard();
}

async function inspectAndSubscribeGatt(deviceId) {
  const services = await BleClient.getServices(deviceId);
  state.services = services;
  logConsole(`Discovered ${services.length} GATT service(s).`, 'tx');

  const writableOptions = [];
  let detectedProtocol = 'Standard GATT';
  let treeHtml = '';

  for (const svc of services) {
    const sUuid = svc.uuid.toLowerCase();
    if (sUuid.includes('feea')) detectedProtocol = 'Da Fit / Urban Pro (0xFEEA)';
    else if (sUuid.includes('6e400001')) detectedProtocol = 'Nordic UART';
    else if (sUuid.includes('00010203')) detectedProtocol = 'FitCloudPro';
    else if (sUuid.includes('fee7')) detectedProtocol = 'OEM Fitness (0xFEE7)';

    treeHtml += `<div class="gatt-svc"><div class="gatt-svc-title">SVC ${escapeHtml(svc.uuid)}</div>`;

    for (const ch of svc.characteristics || []) {
      const cUuid = ch.uuid.toLowerCase();
      const props = Object.entries(ch.properties || {})
        .filter(([, v]) => Boolean(v))
        .map(([k]) => k)
        .join(', ');

      treeHtml += `<div class="gatt-char">↳ ${escapeHtml(ch.uuid)} <span class="gatt-props">[${escapeHtml(props)}]</span></div>`;

      if (ch.properties?.write || ch.properties?.writeWithoutResponse) {
        writableOptions.push({ service: svc.uuid, char: ch.uuid });
      }

      // 1. Read standard Battery Level
      if (sUuid === STANDARD_UUIDS.BATTERY_SERVICE && cUuid === STANDARD_UUIDS.BATTERY_LEVEL) {
        try {
          const dv = await BleClient.read(deviceId, svc.uuid, ch.uuid);
          state.battery = dv.getUint8(0);
          logConsole(`Battery read: ${state.battery}%`);
        } catch {}
      }

      // 2. Subscribe to Standard Heart Rate OR any Notify/Indicate characteristic
      if (ch.properties?.notify || ch.properties?.indicate) {
        try {
          await BleClient.startNotifications(deviceId, svc.uuid, ch.uuid, (dv) => {
            handleIncomingPacket(sUuid, cUuid, dv);
          });
          logConsole(`Subscribed -> ${cUuid.slice(0, 8)}...`, 'tx');
        } catch (err) {
          logConsole(`Sub skipped (${cUuid.slice(0, 8)}): ${err.message || err}`, 'err');
        }
      }
    }
    treeHtml += `</div>`;
  }

  state.protocolName = detectedProtocol;
  $('gattTree').innerHTML = treeHtml || 'No GATT services reported.';

  const select = $('writeCharSelect');
  if (writableOptions.length) {
    select.innerHTML = writableOptions.map((o) =>
      `<option value="${escapeHtml(o.service)}|${escapeHtml(o.char)}">${escapeHtml(o.service.slice(0, 8))} → ${escapeHtml(o.char.slice(0, 8))}</option>`
    ).join('');
  } else {
    select.innerHTML = '<option value="">No writable characteristics found</option>';
  }

  renderDashboard();
}

function handleIncomingPacket(serviceUuid, charUuid, dv) {
  const hex = dataViewToHex(dv);
  logConsole(`RX [${charUuid.slice(4, 8).toUpperCase()}] ${hex}`);

  // Standard BLE Heart Rate Measurement (0x2A37)
  if (charUuid === STANDARD_UUIDS.HEART_RATE_MEASUREMENT || charUuid.includes('2a37')) {
    const flags = dv.getUint8(0);
    const is16Bit = (flags & 0x01) === 1;
    const bpm = is16Bit && dv.byteLength >= 3 ? dv.getUint16(1, true) : dv.getUint8(1);
    recordBpm(bpm);
    return;
  }

  // Standard Battery Notify (0x2A19)
  if (charUuid === STANDARD_UUIDS.BATTERY_LEVEL || charUuid.includes('2a19')) {
    state.battery = dv.getUint8(0);
    renderDashboard();
    return;
  }

  // Heuristic parser for common Da Fit (FE EA) / OEM HR & SpO2 frames
  if (dv.byteLength >= 6 && dv.getUint8(0) === 0xFE && dv.getUint8(1) === 0xEA) {
    const cmd = dv.getUint8(3);
    const val = dv.getUint8(5);
    if ((cmd === 0x51 || cmd === 0x52) && val >= 40 && val <= 210) {
      recordBpm(val);
    } else if (cmd === 0x62 && val >= 85 && val <= 100) {
      state.spo2 = val;
      renderDashboard();
    }
  }
}

async function sendHexCommand() {
  if (!state.connected || !state.deviceId) {
    showToast('Connect your watch first');
    return;
  }
  const target = $('writeCharSelect').value;
  if (!target) {
    showToast('No writable characteristic selected');
    return;
  }
  const bytes = parseHexInput($('hexInput').value);
  if (!bytes.length) {
    showToast('Enter valid hex bytes (e.g. FE EA 20 01 01)');
    return;
  }
  const [svc, ch] = target.split('|');
  const dv = numbersToDataView(bytes);
  const noResp = $('writeNoRespToggle').checked;

  try {
    if (noResp) {
      await BleClient.writeWithoutResponse(state.deviceId, svc, ch, dv);
    } else {
      await BleClient.write(state.deviceId, svc, ch, dv);
    }
    logConsole(`TX [${ch.slice(4, 8).toUpperCase()}] ${dataViewToHex(dv)}`, 'tx');
    showToast('Command sent');
  } catch (err) {
    logConsole(`TX error: ${err.message || err}`, 'err');
    showToast('Write failed — try toggling No-Resp');
  }
}

function copyGattReport() {
  const report = {
    app: 'UrbanFit Companion Native Android',
    device: state.deviceName,
    deviceId: state.deviceId,
    protocol: state.protocolName,
    services: state.services,
  };
  const text = JSON.stringify(report, null, 2);
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(text).then(() => showToast('GATT report copied!'));
  } else {
    const ta = document.createElement('textarea');
    ta.value = text;
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
    showToast('GATT report copied!');
  }
}

// ---------- DEMO SIMULATOR ----------
function toggleDemoMode(force) {
  state.demoMode = typeof force === 'boolean' ? force : !state.demoMode;
  $('demoToggleBtn').classList.toggle('active', state.demoMode);

  if (state.demoMode) {
    state.battery = 86;
    state.spo2 = 98;
    state.protocolName = 'Simulated Urban Pro';
    if (state.steps === 0) addSteps(2450);
    recordBpm(74);
    logConsole('Demo Mode enabled — simulating Urban Pro telemetry', 'tx');
    state.demoTimer = setInterval(() => {
      const base = state.workout.active && !state.workout.paused ? 132 : 76;
      const jitter = Math.round((Math.random() - 0.45) * 10);
      const nextBpm = Math.max(58, Math.min(176, (state.bpm || base) * 0.7 + (base + jitter) * 0.3));
      recordBpm(nextBpm);
      const stepDelta = state.workout.active && !state.workout.paused ? Math.floor(Math.random() * 6) + 3 : Math.random() > 0.5 ? 2 : 0;
      addSteps(stepDelta);
      if (Math.random() > 0.65) {
        logConsole(`RX [SIM] FE EA 10 51 01 ${Math.round(nextBpm).toString(16).toUpperCase().padStart(2, '0')}`);
      }
    }, 1500);
    showToast('Demo Mode Active');
  } else {
    clearInterval(state.demoTimer);
    state.demoTimer = null;
    if (!state.connected) {
      state.protocolName = 'Ready to scan';
    }
    showToast('Demo Mode Stopped');
  }
  updateConnectionUI();
  renderDashboard();
}

// ---------- WORKOUT ENGINE ----------
function formatDuration(sec) {
  const h = String(Math.floor(sec / 3600)).padStart(2, '0');
  const m = String(Math.floor((sec % 3600) / 60)).padStart(2, '0');
  const s = String(sec % 60).padStart(2, '0');
  return `${h}:${m}:${s}`;
}

function renderWorkout() {
  const w = state.workout;
  $('workoutTimer').textContent = formatDuration(w.elapsedSec);
  $('workoutStatusLabel').textContent = !w.active ? 'Ready to start' : w.paused ? `${w.type} · Paused` : `${w.type} · Recording Live`;
  $('wkBpm').textContent = state.bpm ? `${state.bpm}` : '--';
  const avg = w.bpmSamples.length ? Math.round(w.bpmSamples.reduce((a, b) => a + b, 0) / w.bpmSamples.length) : 0;
  $('wkAvgBpm').textContent = avg ? `${avg}` : '--';
  $('wkPeakBpm').textContent = w.peakBpm ? `${w.peakBpm}` : '--';
  $('wkSteps').textContent = String(w.steps);
  $('wkKcal').textContent = `${w.kcal} kcal`;
  $('wkDist').textContent = `${w.distKm.toFixed(2)} km`;

  $('wkStartBtn').classList.toggle('hidden', w.active);
  $('wkActiveControls').classList.toggle('hidden', !w.active);
  $('wkPauseBtn').textContent = w.paused ? 'Resume' : 'Pause';
}

function startWorkout() {
  const w = state.workout;
  w.active = true;
  w.paused = false;
  w.elapsedSec = 0;
  w.steps = 0;
  w.kcal = 0;
  w.distKm = 0;
  w.bpmSamples = state.bpm ? [state.bpm] : [];
  w.peakBpm = state.bpm || 0;

  clearInterval(w.timerId);
  w.timerId = setInterval(() => {
    if (!w.paused) {
      w.elapsedSec += 1;
      renderWorkout();
    }
  }, 1000);
  renderWorkout();
  showToast(`${w.type} started`);
}

function togglePauseWorkout() {
  state.workout.paused = !state.workout.paused;
  renderWorkout();
}

function finishWorkout() {
  const w = state.workout;
  clearInterval(w.timerId);
  const avgBpm = w.bpmSamples.length ? Math.round(w.bpmSamples.reduce((a, b) => a + b, 0) / w.bpmSamples.length) : 0;

  const entry = {
    id: Date.now(),
    date: new Date().toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' }),
    type: w.type,
    durationSec: w.elapsedSec,
    steps: w.steps,
    distKm: w.distKm,
    kcal: w.kcal,
    avgBpm,
    peakBpm: w.peakBpm,
  };

  state.workouts.unshift(entry);
  localStorage.setItem(STORAGE_KEYS.WORKOUTS, JSON.stringify(state.workouts));

  w.active = false;
  w.paused = false;
  w.elapsedSec = 0;
  renderWorkout();
  renderHistory();
  showToast('Workout saved to History!');
}

// ---------- HISTORY & CSV ----------
function renderHistory() {
  const list = $('historyList');
  $('histCount').textContent = String(state.workouts.length);
  const totalSec = state.workouts.reduce((a, b) => a + (b.durationSec || 0), 0);
  const totalKcal = state.workouts.reduce((a, b) => a + (b.kcal || 0), 0);
  $('histMins').textContent = String(Math.round(totalSec / 60));
  $('histKcal').textContent = String(totalKcal);

  if (!state.workouts.length) {
    list.innerHTML = '<div class="card muted-note">No saved workouts yet. Start a session in the Workout tab.</div>';
    return;
  }

  list.innerHTML = state.workouts.map((w) => `
    <div class="hist-card">
      <div>
        <div class="hist-title">${escapeHtml(w.type)} · ${formatDuration(w.durationSec)}</div>
        <div class="hist-meta">${escapeHtml(w.date)} · Avg ${w.avgBpm || '--'} BPM (Peak ${w.peakBpm || '--'})</div>
        <div class="hist-stats">${w.steps} steps · ${Number(w.distKm || 0).toFixed(2)} km · ${w.kcal} kcal</div>
      </div>
      <button class="danger-btn small del-wk-btn" data-id="${w.id}" type="button">✕</button>
    </div>
  `).join('');

  list.querySelectorAll('.del-wk-btn').forEach((btn) => {
    btn.addEventListener('click', () => {
      const id = Number(btn.dataset.id);
      state.workouts = state.workouts.filter((x) => x.id !== id);
      localStorage.setItem(STORAGE_KEYS.WORKOUTS, JSON.stringify(state.workouts));
      renderHistory();
      showToast('Workout deleted');
    });
  });
}

function exportCsv() {
  if (!state.workouts.length) {
    showToast('No workouts to export');
    return;
  }
  const rows = [
    ['Date', 'Activity', 'Duration_Sec', 'Steps', 'Distance_KM', 'Calories', 'Avg_BPM', 'Peak_BPM'],
    ...state.workouts.map((w) => [w.date, w.type, w.durationSec, w.steps, w.distKm, w.kcal, w.avgBpm, w.peakBpm])
  ];
  const csv = rows.map((r) => r.map((v) => `"${String(v).replace(/"/g, '""')}"`).join(',')).join('\n');

  if (navigator.share) {
    try {
      const file = new File([csv], 'urbanfit_workouts.csv', { type: 'text/csv' });
      navigator.share({ title: 'UrbanFit Workouts CSV', files: [file] }).catch(() => fallbackDownloadCsv(csv));
      return;
    } catch {}
  }
  fallbackDownloadCsv(csv);
}

function fallbackDownloadCsv(csv) {
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'urbanfit_workouts.csv';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
  showToast('Exported urbanfit_workouts.csv');
}

// ---------- NAVIGATION & EVENTS ----------
function switchTab(tabName) {
  document.querySelectorAll('.tab-panel').forEach((p) => p.classList.remove('active'));
  document.querySelectorAll('.nav-btn').forEach((b) => b.classList.remove('active'));
  $(`tab-${tabName}`).classList.add('active');
  document.querySelector(`.nav-btn[data-tab="${tabName}"]`).classList.add('active');
  if (tabName === 'dashboard') drawHrChart();
}

function initEvents() {
  document.querySelectorAll('.nav-btn').forEach((btn) => {
    btn.addEventListener('click', () => switchTab(btn.dataset.tab));
  });

  $('demoToggleBtn').addEventListener('click', () => toggleDemoMode());
  $('headerConnectBtn').addEventListener('click', () => {
    switchTab('ble');
    if (!state.connected) startScan();
  });

  $('editGoalBtn').addEventListener('click', () => {
    const val = prompt('Set daily step goal:', String(state.stepsGoal));
    const num = Number(val);
    if (num >= 1000 && num <= 50000) {
      state.stepsGoal = Math.round(num);
      localStorage.setItem(STORAGE_KEYS.GOAL, String(state.stepsGoal));
      renderDashboard();
      showToast(`Daily goal updated to ${state.stepsGoal.toLocaleString()}`);
    }
  });

  // Workout
  document.querySelectorAll('#activityPills .pill').forEach((pill) => {
    pill.addEventListener('click', () => {
      if (state.workout.active) return;
      document.querySelectorAll('#activityPills .pill').forEach((p) => p.classList.remove('active'));
      pill.classList.add('active');
      state.workout.type = pill.dataset.type;
    });
  });

  $('wkStartBtn').addEventListener('click', startWorkout);
  $('wkPauseBtn').addEventListener('click', togglePauseWorkout);
  $('wkFinishBtn').addEventListener('click', finishWorkout);

  // History
  $('exportCsvBtn').addEventListener('click', exportCsv);

  // BLE Lab
  $('scanBleBtn').addEventListener('click', startScan);
  $('disconnectBleBtn').addEventListener('click', disconnectDevice);
  $('showUnnamedToggle').addEventListener('change', renderDeviceList);
  $('reconnectLastBtn').addEventListener('click', async () => {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.LAST_DEVICE) || 'null');
    if (!saved?.deviceId) {
      showToast('No previously paired watch saved yet');
      return;
    }
    const ok = await ensureBleInit();
    if (ok) connectToDevice(saved.deviceId, saved.name || 'Urban Pro Watch');
  });

  $('copyGattBtn').addEventListener('click', copyGattReport);
  $('sendHexBtn').addEventListener('click', sendHexCommand);
  $('clearLogBtn').addEventListener('click', () => { $('packetConsole').innerHTML = ''; });
  document.querySelectorAll('.preset-hex').forEach((btn) => {
    btn.addEventListener('click', () => { $('hexInput').value = btn.dataset.hex; });
  });
}

// ---------- BOOT ----------
initEvents();
$('bleModeBadge').textContent = isNative ? 'Native Android BLE' : 'Web Bluetooth Mode';
updateConnectionUI();
renderDashboard();
renderWorkout();
renderHistory();
logConsole(`UrbanFit booted in ${isNative ? 'Native Android APK' : 'Browser'} mode.`, 'tx');
