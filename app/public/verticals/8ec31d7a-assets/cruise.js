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
let departure = '';
let member = false;
const assets = '/verticals/8ec31d7a-assets';
const shipPhoto = cruise => cruise.port === 'Miami' ? 'icon' : 'utopia';
const photo = (name, alt = '') => `<img class="card-art ${name}" src="${assets}/${name}.webp" alt="${alt}">`;

const plannerHeader = (eyebrow, title, description, theme = '') => `
  <section class="planner-hero ${theme}"><div class="shell">
    <p class="eyebrow">${eyebrow}</p><h1>${title}</h1><p>${description}</p>
  </div></section>`;
const back = (page, label) => `<button class="back" data-page="${page}">← ${label}</button>`;
const card = cruise => `
  <article class="card sailing">
    ${photo(shipPhoto(cruise), cruise.ship)}
    <div class="card-body">
      <p class="eyebrow">${cruise.nights} NIGHTS · FROM ${cruise.port}</p>
      <h2>${cruise.itinerary}</h2>
      <p>${cruise.ship} · ${date(cruise.date)}</p>
      <p>${cruise.id} · ${cruise.stateroom}</p>
      <p class="sailing-route">${cruise.port} → ${cruise.port === 'Miami' ? 'Perfect Day at CocoCay → Philipsburg' : 'Nassau → Perfect Day at CocoCay'} → ${cruise.port}</p>
      <div class="actions"><span class="badge">${cruise.tierLabel}</span>
        <button class="primary" data-booking="${cruise.id}">Plan My Cruise</button></div>
    </div>
  </article>`;

function render(page, focus = true) {
  if (page === 'home') {
    main.innerHTML = `<section class="home-hero"><div class="shell">
      <div class="home-copy"><p class="eyebrow">CARIBBEAN CRUISES</p>
      <h1>Big adventure.<br>Perfect days.</h1>
      <p>Set sail from Florida for turquoise waters, white-sand beaches and Perfect Day at CocoCay.</p>
      <button class="gold" data-page="search">Shop now</button></div>
      <form class="search-box" id="search-cruises" aria-label="Find a cruise">
        <label>Cruising to<select name="destination"><option value="">Anywhere</option><option>Caribbean</option><option>The Bahamas</option></select></label>
        <label>Leaving from<select name="port"><option value="">Any port</option><option>Miami</option><option>Port Canaveral</option></select></label>
        <label>Leaving on<select name="departure"><option value="">Any date</option><option value="2027-02">February 2027</option><option value="2027-03">March 2027</option></select></label>
        <button class="primary" type="submit">Search cruises</button>
      </form>
    </div></section>
    <div class="deals-strip"><span>MORE SUN. MORE SEA. FIND YOUR NEXT GETAWAY.</span><button class="gold" data-page="search">View sailings</button></div>
    <section class="shell home-bottom" id="destinations" tabindex="-1">
      <p class="eyebrow">DISCOVER YOUR NEXT GETAWAY</p><h2>Explore cruise destinations</h2>
      <div class="grid destination-grid">
        <article class="destination beach"><div><h3>Caribbean cruises</h3><p>From ${money(sailings[0].fare * 100)} per person</p><button class="gold" data-destination="Caribbean">Shop now <span class="sr-only">for Caribbean cruises</span></button></div></article>
        <article class="destination bahamas"><div><h3>Bahamas cruises</h3><p>From ${money(sailings[1].fare * 100)} per person</p><button class="gold" data-destination="The Bahamas">Shop now <span class="sr-only">for Bahamas cruises</span></button></div></article>
      </div>
    </section>
    <section class="shell ships" id="ships" tabindex="-1">
      <p class="eyebrow">THE ULTIMATE VACATION</p><h2>Meet the ships</h2>
      <div class="grid">${sailings.map(cruise => `<article class="card">
        ${photo(shipPhoto(cruise), cruise.ship)}<div class="card-body"><h3>${cruise.ship}</h3><p>${cruise.itinerary}</p>
        <button class="text-link" data-departure-port="${cruise.port}">View sailings <span class="sr-only">on ${cruise.ship}</span> →</button></div></article>`).join('')}</div>
    </section>
    <section class="shell promo"><div><p class="eyebrow">ALREADY BOOKED?</p><h2>Make it your Royal Cruise</h2><p>Reserve shore excursions and specialty dining before you sail.</p></div><button class="outline" data-page="trips">Manage Reservation</button>
    </section>`;
  } else if (page === 'search') {
    const results = sailings.filter(cruise => (!destination || cruise.destination === destination) &&
      (!port || cruise.port === port) && (!departure || cruise.date.startsWith(departure)));
    main.innerHTML = `${plannerHeader('FIND A CRUISE', 'Explore cruise sailings', 'Discover your next Perfect Day.')}
      <section class="shell content">${back('home', 'Back to cruise search')}
        <h2>${results.length} ${results.length === 1 ? 'sailing' : 'sailings'} found</h2>
        <div class="grid">${results.map(cruise => `<article class="card sailing">${photo(shipPhoto(cruise), cruise.ship)}<div class="card-body">
        <p class="eyebrow">${cruise.nights} NIGHTS · FROM ${cruise.port}</p><h2>${cruise.itinerary}</h2>
        <p>${cruise.ship} · ${date(cruise.date)}</p><div class="actions"><p>From <strong>${money(cruise.fare * 100)}</strong> / person</p>
        <button class="primary" data-booking="${cruise.id}" data-details>View itinerary</button></div>
        </div></article>`).join('') || '<p>No sailings match those filters.</p>'}</div>
      </section>`;
  } else if (page === 'details') {
    main.innerHTML = `${plannerHeader(sailing.ship, sailing.itinerary, `${sailing.nights} nights · Departs ${date(sailing.date)}`, shipPhoto(sailing))}
      <section class="shell content">${back('search-results', 'Search results')}<h2>Sailing details</h2>
      <div class="grid">${card(sailing)}</div></section>`;
  } else if (page === 'trips') {
    main.innerHTML = `${plannerHeader('MANAGE MY CRUISE', 'My Trips', 'Find everything you need for your upcoming Royal Caribbean vacation.', 'trips-hero')}
      <section class="shell content"><h2>Upcoming cruises</h2><div class="grid">${sailings.map(card).join('')}</div></section>`;
  } else if (page === 'planner') {
    main.innerHTML = `<div class="reservation-bar"><div class="shell"><span><strong>${sailing.ship}</strong> · ${sailing.nights} nights · ${date(sailing.date)}</span><span>Reservation #${sailing.id}</span></div></div>
      ${plannerHeader('BOOK AHEAD & SAVE', 'Cruise Planner', `My Royal Cruise · ${sailing.itinerary}`, 'booked-hero')}
      <section class="shell content planner-content">${back('trips', 'My Trips')}
        <div class="tabs" role="group" aria-label="Planner categories">${['Shore Excursions', 'Dining', 'Port Day Planner'].map(item =>
    `<button data-category="${item}" aria-pressed="${item === category}">${item}</button>`).join('')}</div>
        ${category === 'Port Day Planner' ? `<article class="card port-day">
          <div class="card-body"><p class="eyebrow">COMING SOON</p><h2>Plan your day ashore</h2>
          <p>Build a day-by-day port itinerary around your reservation, excursion times and your ship’s all-aboard deadline.</p></div>
          ${photo('beach', 'Perfect Day at CocoCay from above')}
        </article>` : `<p class="eyebrow">${category === 'Dining' ? 'SAVOR EVERY BITE' : 'MAKE THE MOST OF EVERY PORT'}</p>
        <h2>${category === 'Dining' ? 'Specialty dining' : 'Explore ashore'}</h2>
        <div class="grid">${addOns.filter(item => item.category === category).map(item => `
          <article class="card">
            ${photo(item.art)}<div class="card-body">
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
        <article class="card checkout-item">${photo(addOn.art)}<div class="card-body"><p class="eyebrow">${addOn.category}</p><h2>${addOn.title}</h2>
          <p>${sailing.guests} guests${perNight ? ` · ${sailing.nights} nights` : ''} · ${sailing.stateroom}</p>
          <div class="member"><p class="eyebrow">CROWN &amp; ANCHOR SOCIETY</p><strong>${sailing.tierLabel} member</strong>
          <label><input type="checkbox" id="member-rate" ${member ? 'checked' : ''}> Apply Crown &amp; Anchor pricing</label>
          <small>Eligible savings are calculated when you confirm.</small></div>
        </div></article>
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
  const link = event.target.closest('[data-section]');
  if (link) {
    event.preventDefault();
    if (!sailings.length) return;
    if (!document.getElementById(link.dataset.section)) render('home', false);
    document.getElementById(link.dataset.section).focus();
    return;
  }
  const button = event.target.closest('button');
  if (!button) return;
  const { page, booking, addon, category: selectedCategory, destination: selectedDestination, departurePort } = button.dataset;
  if (page) {
    if (!sailings.length) return;
    if (page === 'search') { destination = ''; port = ''; departure = ''; }
    render(page === 'search-results' ? 'search' : page);
  } else if (selectedDestination || departurePort) {
    destination = selectedDestination || '';
    port = departurePort || '';
    departure = '';
    render('search');
  } else if (booking) {
    sailing = sailings.find(cruise => cruise.id === booking);
    category = 'Shore Excursions';
    render(button.hasAttribute('data-details') ? 'details' : 'planner');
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
    departure = form.elements.departure.value;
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
