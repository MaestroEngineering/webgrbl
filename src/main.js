const status = document.getElementById('status');
const checks = [
  ['Secure context (HTTPS or localhost)', window.isSecureContext],
  ['Web Serial API available', 'serial' in navigator],
];
status.innerHTML = checks
  .map(([name, ok]) => `<li class="${ok ? 'ok' : 'bad'}">${ok ? '✔' : '✘'} ${name}</li>`)
  .join('');
document.getElementById('version').textContent = window.__WEBGRBL_VERSION__ ?? 'dev';
