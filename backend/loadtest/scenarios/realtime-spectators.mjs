#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { io } from 'socket.io-client';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const VALID_SEAT_STATUSES = new Set(['AVAILABLE', 'HELD', 'BOOKED']);
const CONNECT_TIMEOUT_MS = 10_000;
const ACK_TIMEOUT_MS = 10_000;
const CONNECT_BATCH_SIZE = 50;
const CONNECT_BATCH_DELAY_MS = 15;

function parsePositiveInt(raw, fallback) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallback;
  }
  const parsed = Number.parseInt(String(raw).trim(), 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : fallback;
}

function parseDurationSeconds(raw, fallbackSeconds) {
  if (raw === undefined || raw === null || String(raw).trim() === '') {
    return fallbackSeconds;
  }
  const value = String(raw).trim().toLowerCase();
  if (/^\d+(\.\d+)?$/.test(value)) {
    const secs = Math.round(Number.parseFloat(value));
    return secs > 0 ? secs : fallbackSeconds;
  }

  const pattern = /(\d+(?:\.\d+)?)(ms|s|m|h)/g;
  let total = 0;
  let matched = false;
  let match = pattern.exec(value);
  while (match !== null) {
    matched = true;
    const amount = Number.parseFloat(match[1]);
    const unit = match[2];
    if (unit === 'ms') total += amount / 1000;
    else if (unit === 's') total += amount;
    else if (unit === 'm') total += amount * 60;
    else if (unit === 'h') total += amount * 3600;
    match = pattern.exec(value);
  }

  const rounded = Math.round(total);
  return matched && rounded > 0 ? rounded : fallbackSeconds;
}

function delay(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function percentile(values, p) {
  if (values.length === 0) {
    return null;
  }
  const sorted = [...values].sort((a, b) => a - b);
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.ceil((p / 100) * sorted.length) - 1),
  );
  return sorted[idx];
}

function fmtMs(value) {
  return value === null ? 'n/a' : `${value.toFixed(1)} ms`;
}

function emitWithAck(socket, eventName, payload, timeoutMs = ACK_TIMEOUT_MS) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error(`Timed out waiting for ${eventName} ack after ${timeoutMs}ms`));
    }, timeoutMs);

    socket.emit(eventName, payload, (ack) => {
      clearTimeout(timer);
      resolve(ack);
    });
  });
}

function selectTargetEvents(fixtures, targetMode) {
  const stampede = fixtures.stampedeEvent ? [fixtures.stampedeEvent] : [];
  const journey = Array.isArray(fixtures.journeyEvents)
    ? fixtures.journeyEvents
    : [];

  if (targetMode === 'stampede') {
    return stampede.length > 0 ? stampede : journey;
  }
  if (targetMode === 'journey') {
    return journey.length > 0 ? journey : stampede;
  }
  if (targetMode && targetMode !== 'all') {
    return [{ id: targetMode, slug: targetMode }];
  }

  // Default ('all'): combine stampedeEvent and journeyEvents
  const combined = [...stampede, ...journey];
  return combined;
}

function pickEventForUser(index, fixtures, targetMode, fallbackEvents) {
  if (
    targetMode === 'all' &&
    fixtures.stampedeEvent &&
    Array.isArray(fixtures.journeyEvents) &&
    fixtures.journeyEvents.length > 0
  ) {
    // 50% watch stampedeEvent, 50% distributed across journeyEvents so concurrent
    // runs of either `stampede` or `journey` trigger live broadcasts immediately.
    if (index % 2 === 0) {
      return fixtures.stampedeEvent;
    }
    const journeyIndex = Math.floor(index / 2) % fixtures.journeyEvents.length;
    return fixtures.journeyEvents[journeyIndex];
  }
  return fallbackEvents[index % fallbackEvents.length];
}

function isValidSeatsUpdatedPayload(payload, expectedEventId) {
  if (!payload || typeof payload !== 'object') {
    return false;
  }
  if (payload.eventId !== expectedEventId) {
    return false;
  }
  if (!Array.isArray(payload.seatIds) || payload.seatIds.length === 0) {
    return false;
  }
  if (!VALID_SEAT_STATUSES.has(payload.status)) {
    return false;
  }
  if (
    typeof payload.updatedAt !== 'string' ||
    Number.isNaN(Date.parse(payload.updatedAt))
  ) {
    return false;
  }
  return true;
}

async function main() {
  const users = parsePositiveInt(process.env.USERS ?? process.env.VUS, 50);
  const durationSeconds = parseDurationSeconds(process.env.DURATION, 30);
  const baseUrl = (process.env.BASE_URL ?? 'http://127.0.0.1:3002').replace(
    /\/+$/,
    '',
  );
  const fixturesPath =
    process.env.FIXTURES_PATH ?? path.resolve(__dirname, '../.fixtures.json');
  const targetMode = (process.env.TARGET_EVENT ?? 'all').trim();

  const fixtures = JSON.parse(readFileSync(fixturesPath, 'utf8'));
  const targetEvents = selectTargetEvents(fixtures, targetMode);
  if (targetEvents.length === 0) {
    throw new Error(`No events found in fixtures at ${fixturesPath}`);
  }

  console.log(
    `[realtime-spectators] target=${baseUrl}/seats users=${users} duration=${durationSeconds}s mode=${targetMode} events=${targetEvents.length}`,
  );

  const stats = {
    connectSuccess: 0,
    connectFailed: 0,
    joinSuccess: 0,
    joinFailed: 0,
    leaveSuccess: 0,
    leaveFailed: 0,
    unexpectedDisconnects: 0,
    totalBroadcasts: 0,
    totalSeatUpdates: 0,
    invalidPayloads: 0,
    broadcastsByStatus: { AVAILABLE: 0, HELD: 0, BOOKED: 0 },
    broadcastsByEvent: new Map(),
    connectLatenciesMs: [],
    joinLatenciesMs: [],
    deliveryLagMs: [],
    errors: [],
  };

  let shuttingDown = false;
  const activeClients = [];

  async function connectSpectator(index) {
    const event = pickEventForUser(index, fixtures, targetMode, targetEvents);
    const connectStart = performance.now();

    const socket = io(`${baseUrl}/seats`, {
      forceNew: true,
      transports: ['websocket'],
      reconnection: false,
      timeout: CONNECT_TIMEOUT_MS,
    });

    try {
      await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          socket.disconnect();
          reject(
            new Error(`Socket #${index} connect timed out (${CONNECT_TIMEOUT_MS}ms)`),
          );
        }, CONNECT_TIMEOUT_MS);

        socket.once('connect', () => {
          clearTimeout(timer);
          resolve();
        });

        socket.once('connect_error', (err) => {
          clearTimeout(timer);
          socket.disconnect();
          reject(err);
        });
      });
    } catch (error) {
      stats.connectFailed += 1;
      if (stats.errors.length < 10) {
        stats.errors.push(
          `connect#${index}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      return;
    }

    const connectMs = performance.now() - connectStart;
    stats.connectSuccess += 1;
    stats.connectLatenciesMs.push(connectMs);

    socket.on('disconnect', (reason) => {
      if (!shuttingDown) {
        stats.unexpectedDisconnects += 1;
        if (stats.errors.length < 10) {
          stats.errors.push(`disconnect#${index}: ${reason}`);
        }
      }
    });

    socket.on('seats:updated', (payload) => {
      if (!isValidSeatsUpdatedPayload(payload, event.id)) {
        stats.invalidPayloads += 1;
        return;
      }

      stats.totalBroadcasts += 1;
      stats.totalSeatUpdates += payload.seatIds.length;
      stats.broadcastsByStatus[payload.status] += 1;
      stats.broadcastsByEvent.set(
        payload.eventId,
        (stats.broadcastsByEvent.get(payload.eventId) ?? 0) + 1,
      );

      const sentMs = Date.parse(payload.updatedAt);
      const lag = Math.max(0, Date.now() - sentMs);
      stats.deliveryLagMs.push(lag);
    });

    const joinStart = performance.now();
    try {
      const ack = await emitWithAck(socket, 'event:join', { eventId: event.id });
      const joinMs = performance.now() - joinStart;
      if (ack && ack.ok === true && ack.eventId === event.id) {
        stats.joinSuccess += 1;
        stats.joinLatenciesMs.push(joinMs);
        activeClients.push({ index, socket, eventId: event.id });
      } else {
        stats.joinFailed += 1;
        if (stats.errors.length < 10) {
          stats.errors.push(
            `join#${index}: rejected ack=${JSON.stringify(ack)}`,
          );
        }
        socket.disconnect();
      }
    } catch (error) {
      stats.joinFailed += 1;
      if (stats.errors.length < 10) {
        stats.errors.push(
          `join#${index}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }
      socket.disconnect();
    }
  }

  // Connect in batches to avoid local client-side event-loop / fd spikes at high USERS
  for (let start = 0; start < users; start += CONNECT_BATCH_SIZE) {
    const batch = [];
    const end = Math.min(users, start + CONNECT_BATCH_SIZE);
    for (let i = start; i < end; i++) {
      batch.push(connectSpectator(i));
    }
    await Promise.all(batch);
    if (end < users) {
      await delay(CONNECT_BATCH_DELAY_MS);
    }
  }

  const stampedeCount = activeClients.filter(
    (c) => fixtures.stampedeEvent && c.eventId === fixtures.stampedeEvent.id,
  ).length;
  const journeyCount = activeClients.length - stampedeCount;

  console.log(
    `[realtime-spectators] connected=${stats.connectSuccess}/${users} joined=${stats.joinSuccess}/${users} (stampedeRoom=${stampedeCount}, journeyRooms=${journeyCount}) — listening for ${durationSeconds}s...`,
  );

  // Listen for live `seats:updated` events for DURATION seconds (interruptible on SIGINT/SIGTERM)
  let stopWaiting = null;
  const onSignal = () => {
    if (stopWaiting) {
      stopWaiting();
    }
  };
  process.once('SIGINT', onSignal);
  process.once('SIGTERM', onSignal);

  await new Promise((resolve) => {
    let elapsed = 0;
    const heartbeat = setInterval(() => {
      elapsed += 10;
      if (elapsed < durationSeconds) {
        console.log(
          `[realtime-spectators] t=${elapsed}s/${durationSeconds}s broadcasts=${stats.totalBroadcasts} (HELD=${stats.broadcastsByStatus.HELD}, AVAILABLE=${stats.broadcastsByStatus.AVAILABLE}, BOOKED=${stats.broadcastsByStatus.BOOKED})`,
        );
      }
    }, 10_000);

    const timer = setTimeout(() => {
      clearInterval(heartbeat);
      resolve();
    }, durationSeconds * 1000);

    stopWaiting = () => {
      clearTimeout(timer);
      clearInterval(heartbeat);
      resolve();
    };
  });

  process.removeListener('SIGINT', onSignal);
  process.removeListener('SIGTERM', onSignal);

  // Clean teardown: emit event:leave with ack and disconnect every client
  shuttingDown = true;
  await Promise.all(
    activeClients.map(async ({ index, socket, eventId }) => {
      if (!socket.connected) {
        return;
      }
      try {
        const ack = await emitWithAck(
          socket,
          'event:leave',
          { eventId },
          5_000,
        );
        if (ack && ack.ok === true && ack.eventId === eventId) {
          stats.leaveSuccess += 1;
        } else {
          stats.leaveFailed += 1;
          if (stats.errors.length < 10) {
            stats.errors.push(
              `leave#${index}: rejected ack=${JSON.stringify(ack)}`,
            );
          }
        }
      } catch (error) {
        stats.leaveFailed += 1;
        if (stats.errors.length < 10) {
          stats.errors.push(
            `leave#${index}: ${error instanceof Error ? error.message : String(error)}`,
          );
        }
      } finally {
        socket.disconnect();
      }
    }),
  );

  const connectRate = ((stats.connectSuccess / users) * 100).toFixed(2);
  const joinRate = ((stats.joinSuccess / users) * 100).toFixed(2);

  console.log('\n=== Realtime Spectators Summary ===');
  console.log(`Target:                ${baseUrl}/seats`);
  console.log(`Configured users:      ${users}`);
  console.log(`Duration:              ${durationSeconds}s`);
  console.log(
    `Connected:             ${stats.connectSuccess}/${users} (${connectRate}%)`,
  );
  console.log(
    `Connect latency:       p50=${fmtMs(percentile(stats.connectLatenciesMs, 50))}  p95=${fmtMs(percentile(stats.connectLatenciesMs, 95))}  p99=${fmtMs(percentile(stats.connectLatenciesMs, 99))}  max=${fmtMs(percentile(stats.connectLatenciesMs, 100))}`,
  );
  console.log(
    `Room joins (ok:true):  ${stats.joinSuccess}/${users} (${joinRate}%)`,
  );
  console.log(
    `Join ack latency:      p50=${fmtMs(percentile(stats.joinLatenciesMs, 50))}  p95=${fmtMs(percentile(stats.joinLatenciesMs, 95))}`,
  );
  console.log(
    `Broadcasts received:   ${stats.totalBroadcasts} (${stats.totalSeatUpdates} seat updates total)`,
  );
  console.log(
    `  by status:           HELD=${stats.broadcastsByStatus.HELD}  AVAILABLE=${stats.broadcastsByStatus.AVAILABLE}  BOOKED=${stats.broadcastsByStatus.BOOKED}`,
  );
  if (stats.deliveryLagMs.length > 0) {
    console.log(
      `Broadcast lag:         p50=${fmtMs(percentile(stats.deliveryLagMs, 50))}  p95=${fmtMs(percentile(stats.deliveryLagMs, 95))}`,
    );
  }
  console.log(`Invalid/leaked events: ${stats.invalidPayloads}`);
  console.log(`Unexpected drops:      ${stats.unexpectedDisconnects}`);
  console.log(
    `Clean leaves:          ${stats.leaveSuccess}/${activeClients.length}`,
  );

  if (stats.errors.length > 0) {
    console.log('\nSample errors:');
    for (const err of stats.errors) {
      console.log(`  - ${err}`);
    }
  }

  const passed =
    stats.connectFailed === 0 &&
    stats.joinFailed === 0 &&
    stats.leaveFailed === 0 &&
    stats.invalidPayloads === 0 &&
    stats.unexpectedDisconnects === 0;

  console.log(`\nResult:                ${passed ? 'PASS' : 'FAIL'}`);
  process.exit(passed ? 0 : 1);
}

main().catch((error) => {
  console.error(
    `[realtime-spectators] Fatal error: ${error instanceof Error ? error.stack : String(error)}`,
  );
  process.exit(1);
});
