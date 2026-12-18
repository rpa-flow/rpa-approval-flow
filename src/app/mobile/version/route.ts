// Gerado junto com o aplicativo. A consulta não precisa de sessão ou banco.
export const dynamic = "force-static";

export function GET() {
  return Response.json({ version: process.env.MOBILE_BUILD_ID });
}
