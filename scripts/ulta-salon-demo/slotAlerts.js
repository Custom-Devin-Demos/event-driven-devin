// In-browser stand-in for web/src/slotAlerts.js (hosted demo only, no backend).
// A watch that matches gets a CANCELLATION opening OPEN_AFTER_MS later, using the
// same matching and alert text as services/slot-alerts (store wall clock).
import opened from '../../fixtures/slot_opened.json';
import slots from '../../fixtures/slots.json';

export const DEMO_GUEST_ID = 'g_10482';

const OPEN_AFTER_MS = 4000;
const TIME_OF_DAY = { morning: [0, 12], afternoon: [12, 17], evening: [17, 24] };
const watches = new Map();
const timers = new Map();
const announced = new Set();
let seq = 0;

const wallHour = (iso) => Number(iso.slice(11, 13));

function matchesWatch(watch, slot) {
  const [from, to] = watch.timeOfDay ? TIME_OF_DAY[watch.timeOfDay] : [0, 24];
  return (
    watch.status === 'WATCHING' &&
    watch.serviceId === slot.serviceId &&
    (!watch.storeId || watch.storeId === slot.storeId) &&
    (!watch.stylistId || watch.stylistId === slot.stylistId) &&
    (!watch.day || watch.day === slot.start.slice(0, 10)) &&
    wallHour(slot.start) >= from && wallHour(slot.start) < to
  );
}

function slotWhen(iso) {
  const [y, mo, d] = iso.slice(0, 10).split('-').map(Number);
  const day = new Date(Date.UTC(y, mo - 1, d)).toLocaleDateString('en-US', { weekday: 'short', month: 'short', day: 'numeric', timeZone: 'UTC' });
  const hour = wallHour(iso);
  return `${day} at ${hour % 12 || 12}:${iso.slice(14, 16)} ${hour < 12 ? 'AM' : 'PM'}`;
}

function openSlot(watchId) {
  const watch = watches.get(watchId);
  const slot = watch && [opened.slot, ...slots].find((s) => matchesWatch(watch, s));
  if (!slot) return;
  const store = slot.storeName.replace(/^\S+\s/, '');
  const aps = {
    alert: { title: 'A salon slot just opened', body: `${slot.serviceName} with ${slot.stylistName} at ${store}, ${slotWhen(slot.start)}. Tap to book before it goes.` },
    sound: 'default',
  };
  watch.status = 'NOTIFIED';
  watch.notification = { notificationId: `ntf_demo_${seq}`, alertId: `al_demo_${seq}`, sentAt: new Date().toISOString(), reason: opened.reason, slot, aps };
}

export async function listWatches(guestId) {
  const list = [...watches.values()].filter((w) => w.guestId === guestId);
  list.filter((w) => w.status === 'NOTIFIED' && !announced.has(w.watchId)).forEach((w) => {
    announced.add(w.watchId);
    window.dispatchEvent(new CustomEvent('demo:alert', { detail: w.notification }));
  });
  return list.map((w) => ({ ...w }));
}

export async function createWatch(body) {
  if (!body.guestId || !body.serviceId) throw new Error('guestId and serviceId are required');
  seq += 1;
  const watch = {
    watchId: `w_demo${seq}`,
    guestId: body.guestId,
    serviceId: body.serviceId,
    storeId: body.storeId || null,
    stylistId: body.stylistId || null,
    day: body.day || null,
    timeOfDay: body.timeOfDay || null,
    channel: body.channel || 'push',
    status: 'WATCHING',
    createdAt: new Date().toISOString(),
  };
  watches.set(watch.watchId, watch);
  timers.set(watch.watchId, setTimeout(() => openSlot(watch.watchId), OPEN_AFTER_MS));
  return { ...watch };
}

export async function cancelWatch(watchId) {
  const watch = watches.get(watchId);
  if (!watch) throw new Error('watch not found');
  clearTimeout(timers.get(watchId));
  watches.delete(watchId);
  return { ...watch, status: 'CANCELLED' };
}
