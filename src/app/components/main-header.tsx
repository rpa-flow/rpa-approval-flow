"use client";

import { ComponentType, useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { BarChart3, Building2, FileText, Truck, LayoutDashboard, Settings, Tags, UserCircle, Users } from "lucide-react";
import { AppHeader } from "@/app/components/app-header";

type HeaderLink = { href: string; label: string; icon: ComponentType<{ size?: number | string; className?: string }>; adminOnly?: boolean; children?: HeaderLink[] };

const DEFAULT_HEADER_LINKS: HeaderLink[] = [
  { href: "/dashboard", label: "Dashboard", icon: LayoutDashboard },
  { href: "/lancamentos", label: "Lançamentos", icon: FileText },
  { href: "/contrato", label: "Contrato", icon: FileText },
  { href: "/relatorios", label: "Relatórios", icon: BarChart3 },
  { href: "/notas", label: "Lançar nota", icon: FileText },
  { href: "/fornecedores", label: "Fornecedores", icon: Truck },
  { href: "/empresas", label: "Empresas", icon: Building2 },
  { href: "/gestores", label: "Gestores", icon: Users },
  { href: "/categorias-fornecedores", label: "Categorias", icon: Tags },
  { href: "/notas/revisoes", label: "Revisões administrativas", icon: FileText },
  { href: "/configuracoes", label: "Configurações", icon: Settings, children: [{ href: "/configuracoes/workflows", label: "Workflow de aprovação", icon: FileText, adminOnly: true }] },
  { href: "/perfil", label: "Perfil", icon: UserCircle }
];

type ManagerRole = "ADMIN" | "GESTOR" | "FORNECEDOR";

type MainHeaderProps = {
  title: string;
  subtitle?: string;
};

export function MainHeader(_: MainHeaderProps) {
  const [role, setRole] = useState<ManagerRole | null>(null);
  const [isSa, setIsSa] = useState(false);
  const [owner, setOwner] = useState(false);
  const [pending, setPending] = useState(false);
  const [acessoRelatorios, setAcessoRelatorios] = useState(false);
  const router = useRouter();

  useEffect(() => {
    let isMounted = true;

    async function loadRole() {
      try {
        const res = await fetch("/api/auth/me");
        if (!res.ok) return;
        const data = await res.json();
        if (isMounted) {
          setRole(data.manager.role as ManagerRole);
          setOwner(data.manager.donoContrato === true);
          const hidden = document.cookie.split(";").some(cookie => cookie.trim() === "contract_reminder_hidden=1");
          setPending(data.manager.pagamentoContratoPendente === true && !hidden);
          setIsSa(data.manager.role === "ADMIN" && data.manager.acessoLancamentos === true);
          setAcessoRelatorios(Boolean(data.manager.acessoRelatorios));
        }
      } catch {
        // Mantém fallback sem o link de lançamento para perfis não conhecidos.
      }
    }

    loadRole();
    return () => {
      isMounted = false;
    };
  }, []);

  const filteredLinks = useMemo(() => {
    return DEFAULT_HEADER_LINKS.map((link) => ({
      ...link,
      children: link.children?.filter((child) => !child.adminOnly || role === "ADMIN")
    })).filter((link) => {
      if (link.href === "/contrato") return owner || isSa;
      if (["/lancamentos", "/empresas", "/notas/revisoes", "/configuracoes"].includes(link.href)) {
        return isSa;
      }
      if (link.href === "/relatorios") {
        return role === "ADMIN" || acessoRelatorios;
      }

      if (link.href === "/notas") {
        return role === "ADMIN" || role === "FORNECEDOR";
      }

      if (link.href === "/gestores" || link.href === "/categorias-fornecedores") {
        return role === "ADMIN";
      }

      return true;
    });
  }, [isSa, owner, acessoRelatorios, role]);

  async function logout() {
    await fetch("/api/auth/logout", { method: "POST" });
    router.push("/login");
  }

  return <>
    <AppHeader links={filteredLinks} onLogout={logout} />
    {owner && pending && (
      <div className="flex justify-end" role="status">
        <div className="flex items-center rounded-md border border-amber-300 bg-amber-50 text-amber-900">
          <Link href="/contrato" className="px-2 py-1 text-xs font-semibold hover:underline">
            Pagamento do contrato pendente
          </Link>
          <button
            type="button"
            aria-label="Fechar aviso até o próximo login"
            className="grid h-8 w-8 shrink-0 place-items-center rounded-md bg-transparent p-0 text-lg leading-none text-amber-900 hover:bg-amber-100"
            onClick={() => {
              document.cookie = "contract_reminder_hidden=1; Path=/; SameSite=Lax";
              setPending(false);
            }}
          >
            ×
          </button>
        </div>
      </div>
    )}
  </>;
}
