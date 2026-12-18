export function isSa(manager: { id: string; role: string } | null) {
  const saId = process.env.SA_MANAGER_ID?.trim();
  return Boolean(saId && manager?.role === "ADMIN" && manager.id === saId);
}

export const canAccessPostings = isSa;
