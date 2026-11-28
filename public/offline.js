// the offline page: back to the app as soon as the network returns (or on the button)
const back = () => location.replace(location.pathname === '/offline.html' ? '/' : location.href);
document.querySelector('[data-retry]').addEventListener('click', back);
window.addEventListener('online', back);
