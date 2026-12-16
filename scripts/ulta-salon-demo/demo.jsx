// Hosted-demo layer: open-slot toast (the push alert) and the Book confirmation.
import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import { BellRing, CalendarCheck, Check, X } from 'lucide-react';
import brand from '../../brand/brand.json';
import booking from '../../fixtures/slot_alert.json';
import { formatSlotDay, formatSlotTime } from '../src/slots';
import './demo.css';

const shortStore = (name) => name.replace(/^\S+\s/, '');

function useWindowEvent(name, handler) {
  useEffect(() => {
    const on = (e) => handler(e.detail);
    window.addEventListener(name, on);
    return () => window.removeEventListener(name, on);
  }, [name, handler]);
}

function Toast({ alert, onClose }) {
  return (
    <div className="demo-toast" role="status" aria-live="polite">
      <BellRing className="demo-toast-ico" size={22} strokeWidth={1.75} aria-hidden />
      <div className="demo-toast-body">
        <p className="demo-toast-app">{brand.name} · now</p>
        <p className="demo-toast-title">{alert.aps.alert.title}</p>
        <p>{alert.aps.alert.body}</p>
        <button className="btn" onClick={() => { onClose(); window.dispatchEvent(new CustomEvent('demo:book', { detail: alert.slot })); }}>Book</button>
      </div>
      <button className="demo-x" aria-label="Dismiss" onClick={onClose}><X size={18} /></button>
    </div>
  );
}

function Booking({ slot, onClose }) {
  const [booked, setBooked] = useState(null);
  const rows = [
    ['Stylist', slot.stylistName],
    ['Service', `${slot.serviceName} · ${slot.durationMin} min · $${slot.price.toFixed(0)}`],
    ['Store', shortStore(slot.storeName)],
    ['Date and time', `${formatSlotDay(slot.start)} at ${formatSlotTime(slot.start)} (store time)`],
    ['Deposit', slot.depositRequired ? `$${slot.depositRequired.toFixed(2)}` : 'None'],
  ];
  const confirm = () => setBooked(booking.booking.slotId === slot.slotId ? booking.booking.bookingId : `b_demo${Date.now().toString().slice(-5)}`);
  return (
    <div className="demo-scrim" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="demo-modal" role="dialog" aria-modal="true" aria-labelledby="demo-book-title">
        <button className="demo-x" aria-label="Close" onClick={onClose}><X size={20} /></button>
        {booked ? (
          <p className="demo-booked"><Check size={18} aria-hidden /> Booked</p>
        ) : (
          <CalendarCheck size={28} strokeWidth={1.5} aria-hidden />
        )}
        <h3 id="demo-book-title">{booked ? 'You\u2019re booked!' : 'Confirm your appointment'}</h3>
        <dl>{rows.map(([k, v]) => <div key={k}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
        {booked ? (
          <>
            <p className="demo-ref">Confirmation {booked} · Demo booking, nothing was charged.</p>
            <button className="btn" onClick={onClose}>Done</button>
          </>
        ) : (
          <button className="btn" onClick={confirm}>Confirm booking</button>
        )}
      </div>
    </div>
  );
}

function DemoLayer() {
  const [alert, setAlert] = useState(null);
  const [slot, setSlot] = useState(null);
  useWindowEvent('demo:alert', setAlert);
  useWindowEvent('demo:book', setSlot);
  return (
    <>
      {alert && <Toast alert={alert} onClose={() => setAlert(null)} />}
      {slot && <Booking key={slot.slotId} slot={slot} onClose={() => setSlot(null)} />}
    </>
  );
}

const host = document.createElement('div');
host.id = 'demo-layer';
document.body.appendChild(host);
createRoot(host).render(<DemoLayer />);
