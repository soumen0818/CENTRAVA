// Shows new payments and webhooks without reloading: replaces the part of the page marked data-live.
const live = document.querySelector("[data-live]");

async function refresh() {
  if (document.hidden) return;
  const response = await fetch(location.href).catch(() => null);
  if (!response?.ok) return;
  const page = new DOMParser().parseFromString(await response.text(), "text/html");
  const next = page.querySelector("[data-live]");
  if (next && next.innerHTML !== live.innerHTML) live.innerHTML = next.innerHTML;
}

if (live) setInterval(refresh, 3000);
