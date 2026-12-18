// A sessão e os dados fiscais permanecem sob controle do servidor.
self.addEventListener("push", event => {
  const { invoiceId, test } = event.data?.json() || {};
  event.waitUntil(self.registration.showNotification("Minas • Aprovações", {
    body: test ? "Teste de notificação neste aparelho." : "Você recebeu uma tarefa de aprovação. Toque para conferir.",
    icon: "/mobile-192.png",
    tag: test ? "push-test" : invoiceId,
    data: { invoiceId }
  }));
});

self.addEventListener("notificationclick", event => {
  event.notification.close();
  const target = new URL("/mobile", self.location.origin);
  const id = event.notification.data?.invoiceId;
  if (typeof id === "string" && id) target.searchParams.set("invoiceId", id);
  // Não substituir uma decisão em andamento em outra janela.
  event.waitUntil(self.clients.openWindow(target.href));
});
