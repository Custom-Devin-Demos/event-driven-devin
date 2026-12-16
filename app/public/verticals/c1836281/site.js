/* global URLSearchParams, window, document, fetch, FormData, localStorage */

(() => {
  const reportsOff = new URLSearchParams(window.location.search).get('reports') === 'off';
  if (reportsOff) {
    for (const link of document.querySelectorAll('.home-link, #footer-contact')) {
      const url = new URL(link.href);
      url.searchParams.set('reports', 'off');
      link.href = url.href;
    }
  }

  const form = document.getElementById('support-form');
  if (!form) return;

  const button = form.querySelector('button');
  const status = form.querySelector('[role="status"]');
  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (button.disabled) return;

    button.disabled = true;
    button.textContent = 'Submitting…';
    status.textContent = 'Sending your support request.';

    try {
      const response = await fetch(form.action, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'X-Demo-Alerts': reportsOff ? 'off' : 'on' },
        body: JSON.stringify({
          ...Object.fromEntries(new FormData(form)),
          devinUserId: localStorage.getItem('devinUserId') || '',
          devinOrgId: localStorage.getItem('devinOrgId') || '',
          devinEmail: localStorage.getItem('devinEmail') || '',
        }),
      });
      const result = await response.json();
      if (response.status === 400 && typeof result?.error === 'string' && result.error.trim()) {
        status.textContent = result.error;
        return;
      }
      if (!response.ok || !result?.success) throw new Error('Could not submit request.');
      status.textContent = 'Thanks! Your support request has been received.';
    } catch {
      status.textContent = 'Could not submit your support request. Please try again.';
    } finally {
      button.disabled = false;
      button.textContent = 'Submit';
    }
  });
})();
