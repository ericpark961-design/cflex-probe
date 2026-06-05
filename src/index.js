// index.js — cflex-probe main entry
// Responsibilities:
//   1. Fetch device config from cflex on boot + periodically (config sync)
//   2. Poll all UPS devices on POLL_INTERVAL_MS schedule
//   3. Forward telemetry + alerts to cflex
//   4. Drain local buffer when cflex reachable
//   5. Send heartbeat every HEARTBEAT_INTERVAL_MS
//   6. Purge old buffered events daily
const cfg = require('./config');
const buffer = require('./buffer');
const forwarder = require('./forwarder');
const upsPoller = require('./pollers/ups');

let devices = [];
let polling = false;

async function loadDevices() {
  const remote = await forwarder.fetchDeviceConfig();
  if (remote && remote.length) {
    devices = remote;
    console.log(`[probe] loaded ${devices.length} devices from cflex`);
  } else if (!devices.length) {
    console.log('[probe] no devices from cflex yet — polling disabled');
  }
}

async function pollAll() {
  if (polling) { console.log('[probe] skip — previous cycle still running'); return; }
  polling = true;
  const t0 = Date.now();
  let ok = 0, fail = 0;
  for (const d of devices) {
    try {
      await upsPoller.pollDevice(d);
      ok++;
    } catch (e) {
      console.error('[probe]', d.name, 'poll error:', e.message);
      fail++;
    }
  }
  const took = Date.now() - t0;
  console.log(`[probe] cycle: ${ok} ok, ${fail} fail, ${took}ms`);
  polling = false;
}

async function bootstrap() {
  console.log(`[probe] starting cflex-probe v${require('../package.json').version}`);
  console.log(`[probe] tenant=${cfg.tenantId} probe_id=${cfg.probeId}`);
  console.log(`[probe] cflex=${cfg.cflexUrl}`);

  await loadDevices();

  // Reload device config every 5 minutes
  setInterval(loadDevices, 5 * 60 * 1000);

  // Poll cycle
  setInterval(pollAll, cfg.pollIntervalMs);
  // First cycle after 5 seconds (let device config settle)
  setTimeout(pollAll, 5000);

  // Heartbeat
  setInterval(() => {
    forwarder.heartbeat({ devices_count: devices.length });
  }, cfg.heartbeatIntervalMs);
  forwarder.heartbeat({ devices_count: 0, boot: true });

  // Drain buffer every 30s
  setInterval(async () => {
    const r = await forwarder.drain();
    if (r.drained > 0) console.log(`[probe] drained ${r.drained} buffered events`);
  }, 30000);

  // Daily retention purge
  setInterval(() => {
    const removed = buffer.purgeOld();
    if (removed > 0) console.log(`[probe] purged ${removed} buffered events older than ${cfg.bufferRetentionDays}d`);
  }, 24 * 3600 * 1000);
}

process.on('SIGTERM', () => { console.log('[probe] SIGTERM received, exiting'); process.exit(0); });
process.on('SIGINT',  () => { console.log('[probe] SIGINT received, exiting');  process.exit(0); });
process.on('uncaughtException', (e) => { console.error('[probe] uncaught:', e); });
process.on('unhandledRejection', (e) => { console.error('[probe] unhandled rejection:', e); });

bootstrap().catch((e) => { console.error('[probe] fatal bootstrap:', e); process.exit(1); });
