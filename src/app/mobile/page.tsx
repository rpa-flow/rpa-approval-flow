import type { Metadata, Viewport } from "next";
import MobileApp from "./mobile-app";
import DeviceControls from "./device-controls";

export const metadata: Metadata = {
  title: "Aprovações | Minas Mineração",
  description: "Consulte e aprove suas notas pelo celular.",
  manifest: "/mobile.webmanifest",
  appleWebApp: { capable: true, title: "Aprovações" },
  icons: { apple: "/mobile-180.png", icon: "/mobile-192.png" }
};

export const viewport: Viewport = { themeColor: "#2b3a7e" };

export default function MobilePage() {
  return <MobileApp><DeviceControls /></MobileApp>;
}
