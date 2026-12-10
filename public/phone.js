/* The phone page, opened from the QR code. Take or pick a photo and it gets sent to the computer.
   No sign-in needed: the random id in the link works like a password and expires after 15 minutes. */

const esc = t => String(t).replace(/[&<>"]/g, c => ({'&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;'}[c]));
const id = location.pathname.split('/').pop();
const $app = document.getElementById('app');
const state = {phase: 'checking', err: null, preview: null}; // checking, ready, sending, sent or expired

// Draws the page for the current phase
function render() {
  const s = state;
  if (s.phase === 'checking') {
    $app.innerHTML = '<div class="empty"><span class="spin"></span>Connecting to your computer…</div>';
    return;
  }
  if (s.phase === 'expired') {
    $app.innerHTML = `<div class="card"><h2>This link has expired</h2><p class="sub flush">On your computer, open Scan groceries and choose Use my phone again to get a new QR code.</p></div>`;
    return;
  }
  const busy = s.phase === 'sending';
  $app.innerHTML = `<h2>${s.phase === 'sent' ? 'Photo sent' : 'Send a photo to your computer'}</h2>
  <p class="sub">${s.phase === 'sent'
    ? 'It is on your computer now. Continue there, or send a different photo.'
    : 'Take a picture of your groceries, or choose one from your photos. It will appear on your computer.'}</p>
  ${s.err ? `<div class="bar err" role="alert">${esc(s.err)}</div>` : ''}
  ${s.preview ? `<div class="prev mb-14"><img src="${s.preview}" alt="Photo you sent"></div>` : ''}
  <div class="pick">
    <label class="b pri btn ${busy ? 'off' : ''}">📷 Take a picture<input type="file" accept="image/*" capture="environment" hidden ${busy ? 'disabled' : ''}></label>
    <label class="b btn ${busy ? 'off' : ''}">🖼️ Choose from photos<input type="file" accept="image/*" hidden ${busy ? 'disabled' : ''}></label>
  </div>
  ${busy ? '<div class="empty"><span class="spin"></span>Sending…</div>' : ''}`;
}

// Shrink the photo so it uploads fast (same as the main app)
async function shrinkPhoto(file, maxSide = 1568) {
  const img = await createImageBitmap(file);
  const r = Math.min(1, maxSide / Math.max(img.width, img.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(img.width * r);
  canvas.height = Math.round(img.height * r);
  const ctx = canvas.getContext('2d');
  ctx.fillStyle = '#fff';
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  img.close();
  return canvas.toDataURL('image/jpeg', 0.85);
}

// Uploads a photo to the computer
async function send(file) {
  state.phase = 'sending';
  state.err = null;
  render();
  try {
    let dataUrl;
    try {
      dataUrl = await shrinkPhoto(file);
    } catch {
      throw new Error('Could not read that photo. Try a different one.');
    }
    const res = await fetch(`/api/handoff/${encodeURIComponent(id)}/photo`, {
      method: 'POST',
      headers: {'Content-Type': 'application/json'},
      body: JSON.stringify({media_type: 'image/jpeg', image: dataUrl.slice(dataUrl.indexOf(',') + 1)})
    }).catch(() => {
      throw new Error('Could not reach your computer. Make sure your phone is on the same Wi-Fi, then retry.');
    });
    if (res.status === 404) return Object.assign(state, {phase: 'expired'}), render();
    const body = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(body.error || 'Sending failed. Please retry.');
    Object.assign(state, {phase: 'sent', preview: dataUrl});
  } catch (e) {
    Object.assign(state, {phase: state.preview ? 'sent' : 'ready', err: e.message});
  }
  render();
}

document.addEventListener('change', e => {
  const file = e.target.files?.[0];
  e.target.value = ''; // lets you pick the same photo again
  if (!file) return;
  if (!file.type.startsWith('image/')) {
    state.err = 'That file is not a photo.';
    return render();
  }
  send(file);
});

render(); // show "Connecting…" right away
// Check the link still works
(async () => {
  try {
    const res = await fetch(`/api/handoff/${encodeURIComponent(id)}/check`, {signal: AbortSignal.timeout(10000)});
    state.phase = res.ok ? 'ready' : 'expired';
  } catch {
    state.phase = 'ready';
    state.err = 'Could not reach your computer. Make sure your phone is on the same Wi-Fi as your computer.';
  }
  render();
})();
