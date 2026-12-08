/* global document, fetch */
const main = document.querySelector('#main');
const api = '/api/8ec31d7a';
const money = cents => new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(cents / 100);
const date = value => new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(new Date(value));
let sailings = [];
let addOns = [];
let sailing;
let addOn;
let category = 'Shore Excursions';
let destination = '';
let port = '';
let member = false;

const plannerHeader = (eyebrow, title, description) => `
  <section class="planner-hero"><div class="shell">
    <p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p>${description}</p>
  </div></section>`;
const back = (page, label) => `<button class="back" data-page="${page}">← ${label}</button>`;
const card = cruise => `
  <article class="card sailing">
    <div class="card-art ship-art"></div>
    <div class="card-body">
      <p class="eyebrow">${cruise.nights} NIGHTS · FROM ${cruise.port}</p>
      <h2>${cruise.itinerary}</h2>
      <p>${cruise.ship} · ${date(cruise.date)}</p>
      <p>${cruise.id} · ${cruise.stateroom}</p>
      <div class="actions"><span class="badge">${cruise.tierLabel}</span>
        <button class="primary" data-booking="${cruise.id}">Plan My Cruise</button></div>
    </div>
  </article>`;

function render(page, focus = true) {
  if (page === 'home') {
    main.innerHTML = `<section class="home-hero"><div class="shell">
      <p class="eyebrow">CARIBBEAN CRUISES</p>
      <h1>BIG ADVENTURE.<br>PERFECT DAYS.</h1>
      <p>Island-hop from Miami to turquoise waters, white-sand beaches and Perfect Day at CocoCay.</p>
      <button class="gold" data-page="search">Explore cruises</button>
    </div></section>
    <section class="shell home-bottom">
      <form class="search-box" id="search-cruises">
        <h2>Find a cruise</h2>
        <label>Cruising to<select name="destination"><option value="">Anywhere</option><option>Caribbean</option><option>The Bahamas</option></select></label>
        <label>Leaving from<select name="port"><option value="">Any port</option><option>Miami</option><option>Port Canaveral</option></select></label>
        <button class="primary" type="submit">Search cruises</button>
      </form>
      <div class="promo"><div><p class="eyebrow">ALREADY BOOKED?</p><h2>Make it your Royal Cruise</h2><p>Explore shore excursions and specialty dining before you sail.</p></div><button class="outline" data-page="trips">Manage Reservation</button></div>
    </section>`;
  } else if (page === 'search') {
    const results = sailings.filter(cruise => (!destination || cruise.destination === destination) && (!port || cruise.port === port));
    main.innerHTML = `${plannerHeader('FIND A CRUISE', 'Explore Caribbean sailings', 'Discover your next Perfect Day.')}
      <section class="shell content">${back('home', 'Back to cruise search')}
        <div class="grid">${results.map(cruise => `<article class="card sailing"><div class="card-art ship-art"></div><div class="card-body">
        <p class="eyebrow">${cruise.nights} NIGHTS · FROM ${cruise.port}</p><h2>${cruise.itinerary}</h2>
        <p>${cruise.ship} · ${date(cruise.date)}</p><p>From <strong>${money(cruise.fare * 100)}</strong> / person</p>
        </div></article>`).join('') || '<p>No sailings match those filters.</p>'}</div>
      </section>`;
  } else if (page === 'trips') {
    main.innerHTML = `${plannerHeader('MANAGE RESERVATION', 'My Trips', 'Your upcoming sailings, all in one place.')}
      <section class="shell content"><h2>Upcoming cruises</h2><div class="grid">${sailings.map(card).join('')}</div></section>`;
  } else if (page === 'planner') {
    main.innerHTML = `${plannerHeader('MY ROYAL CRUISE', 'Cruise Planner', `${sailing.ship} · ${sailing.nights} nights · ${date(sailing.date)}`)}
      <section class="shell content">${back('trips', 'My Trips')}
        <div class="tabs" role="group" aria-label="Planner categories">${['Shore Excursions', 'Dining', 'Port Day Planner'].map(item =>
    `<button data-category="${item}" aria-pressed="${item === category}">${item}</button>`).join('')}</div>
        ${category === 'Port Day Planner' ? `<article class="card card-body">
          <p class="eyebrow">COMING SOON</p><h2>Plan your day ashore</h2>
          <p>Build a day-by-day port itinerary around your reservation, excursion times and your ship’s all-aboard deadline.</p>
        </article>` : `<h2>${category === 'Dining' ? 'Specialty dining' : 'Explore ashore'}</h2>
        <div class="grid">${addOns.filter(item => item.category === category).map(item => `
          <article class="card">
            <div class="card-art ${item.art}"></div><div class="card-body">
              <p class="eyebrow">${item.subtitle}</p><h3>${item.title}</h3><p>${item.description}</p>
              <div class="actions"><span><strong>${money(item.unitCents)}</strong><small> per guest${item.basis === 'PER_GUEST_PER_NIGHT' ? ' / night' : ''}</small></span>
                <button class="primary" data-addon="${item.id}">Add to Cart</button></div>
            </div>
          </article>`).join('')}</div>`}
      </section>`;
  } else if (page === 'cart') {
    const perNight = addOn.basis === 'PER_GUEST_PER_NIGHT';
    const quantity = sailing.guests * (perNight ? sailing.nights : 1);
    main.innerHTML = `${plannerHeader('MY ROYAL CRUISE', 'Review Add-On', `${sailing.ship} · Reservation ${sailing.id}`)}
      <section class="shell content">${back('planner', 'Cruise Planner')}
      <div class="checkout-grid">
        <article class="card card-body"><p class="eyebrow">${addOn.category}</p><h2>${addOn.title}</h2>
          <p>${sailing.guests} guests${perNight ? ` · ${sailing.nights} nights` : ''} · ${sailing.stateroom}</p>
          <div class="member"><p class="eyebrow">CROWN &amp; ANCHOR SOCIETY</p><strong>${sailing.tierLabel} member</strong>
          <label><input type="checkbox" id="member-rate" ${member ? 'checked' : ''}> Apply Crown &amp; Anchor pricing</label>
          <small>Eligible savings are calculated when you confirm.</small></div>
        </article>
        <form id="checkout" class="card card-body summary"><h2>Order Summary</h2>
          <div class="total"><span>Pre-discount subtotal</span><strong>${money(addOn.unitCents * quantity)}</strong></div>
          <p class="muted">Prices in USD · Demo only</p>
          <button class="primary" type="submit">Confirm Add-On</button>
          <div class="notice" id="checkout-result" role="status" hidden></div>
        </form>
      </div></section>`;
  }
  if (focus) main.focus();
}

document.addEventListener('click', event => {
  const button = event.target.closest('button');
  if (!button) return;
  const { page, booking, addon, category: selectedCategory } = button.dataset;
  if (page) {
    if (page === 'search') { destination = ''; port = ''; }
    render(page);
  } else if (booking) {
    sailing = sailings.find(cruise => cruise.id === booking);
    category = 'Shore Excursions';
    render('planner');
  } else if (addon) {
    addOn = addOns.find(item => item.id === addon);
    member = false;
    render('cart');
  } else if (selectedCategory) {
    category = selectedCategory;
    render('planner', false);
    main.querySelector('.tabs [aria-pressed="true"]').focus();
  }
});

document.addEventListener('change', event => {
  if (event.target.id === 'member-rate') member = event.target.checked;
});

main.addEventListener('submit', async event => {
  const form = event.target;
  event.preventDefault();
  if (form.id === 'search-cruises') {
    destination = form.elements.destination.value;
    port = form.elements.port.value;
    return render('search');
  }
  if (form.id !== 'checkout') return;

  const button = form.querySelector('button');
  const checkbox = main.querySelector('#member-rate');
  const notice = form.querySelector('#checkout-result');
  button.disabled = true;
  checkbox.disabled = true;
  notice.hidden = true;
  try {
    const response = await fetch(`${api}/checkout`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ bookingId: sailing.id, addOnId: addOn.id, useMemberPricing: member }),
    });
    const result = await response.json();
    notice.classList.toggle('failure', !response.ok);
    notice.textContent = response.ok
      ? `Add-on confirmed · ${result.confirmation} · ${money(result.totalCents)} total. No payment was taken.`
      : `${result.error}${result.requestId ? ` Reference: ${result.code} · ${result.requestId}` : ''}`;
    if (response.ok) return;
  } catch {
    notice.classList.add('failure');
    notice.textContent = 'The Cruise Planner couldn’t connect. Try again in a moment.';
  } finally {
    notice.hidden = false;
  }
  button.disabled = false;
  checkbox.disabled = false;
});

fetch(`${api}/catalog`).then(response => {
  if (!response.ok) throw new Error('Planner catalog unavailable');
  return response.json();
}).then(catalog => {
  ({ sailings, addOns } = catalog);
  render('home', false);
}).catch(() => {
  main.innerHTML = '<p class="shell" role="alert">Cruise Planner is unavailable. Please refresh to try again.</p>';
});
