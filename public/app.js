// Small, dependency-free enhancements.
document.addEventListener('submit', function (e) {
  var msg = e.target.getAttribute('data-confirm');
  if (msg && !window.confirm(msg)) e.preventDefault();
});

// Customers chat: poll for new messages and send without reloading.
(function () {
  var box = document.getElementById('chat-box');
  var form = document.getElementById('chat-form');
  if (!box || !form) return;
  var last = Number(box.getAttribute('data-last')) || 0;
  var busy = false;
  function bottom() { box.scrollTop = box.scrollHeight; }
  function poll() {
    if (busy || document.hidden) return;
    busy = true;
    fetch('/chat/new?after=' + last, { credentials: 'same-origin', headers: { 'X-Requested-With': 'fetch' } })
      .then(function (r) { return r.ok ? r.json() : null; })
      .then(function (d) {
        if (d && d.html) {
          var empty = document.getElementById('chat-empty'); if (empty) empty.remove();
          box.insertAdjacentHTML('beforeend', d.html); last = d.last; bottom();
        }
      }).catch(function () {}).then(function () { busy = false; });
  }
  form.addEventListener('submit', function (e) {
    e.preventDefault();
    var ta = form.querySelector('textarea');
    if (!ta.value.trim()) return;
    var data = new URLSearchParams(new FormData(form));
    fetch('/chat', { method: 'POST', credentials: 'same-origin', body: data,
      headers: { 'X-Requested-With': 'fetch', 'Content-Type': 'application/x-www-form-urlencoded' } })
      .then(function (r) { if (r.ok) { ta.value = ''; poll(); } })
      .catch(function () {});
  });
  bottom();
  setInterval(poll, 4000);
})();
