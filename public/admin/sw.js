// Shows notifications while the admin screens are closed. It does not cache anything.
addEventListener("push", (event) => {
  const { title, body, hash } = event.data.json();
  event.waitUntil(registration.showNotification(title, { body, data: { hash } }));
});

addEventListener("notificationclick", (event) => {
  event.notification.close();
  event.waitUntil(open(event.notification.data.hash));
});

async function open(hash) {
  const url = new URL(`/admin/${hash}`, location.origin).href;
  const [screen] = await clients.matchAll({ type: "window" });
  if (!screen) return clients.openWindow(url);
  await screen.navigate(url);
  return screen.focus();
}
