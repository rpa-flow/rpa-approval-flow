export function isContractOwner(manager: { id: string; role: string } | null) {
  const owner = process.env.CONTRACT_OWNER_MANAGER_ID?.trim();
  return Boolean(owner && manager?.id === owner && (manager.role === "ADMIN" || manager.role === "GESTOR"));
}

export function contractCalendar(now = new Date()) {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "America/Sao_Paulo", year: "numeric", month: "2-digit", day: "2-digit"
  }).formatToParts(now);
  const part = (type: string) => parts.find(p => p.type === type)!.value;
  const month = `${part("year")}-${part("month")}`;
  return { month, today: `${month}-${part("day")}`, showReminder: Number(part("day")) >= 10 };
}
