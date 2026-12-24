// Same-origin proxy: the browser calls `/api/v1/...` and this forwards to the API (lib/api-proxy.ts).
import { proxyToApi } from "../../../lib/api-proxy";
import { apiUrl } from "../../../lib/env";

export const dynamic = "force-dynamic";

interface Context {
  params: Promise<{ path: string[] }>;
}

async function handle(request: Request, { params }: Context): Promise<Response> {
  const { path } = await params;
  return proxyToApi(request, path, { apiBase: apiUrl() });
}

export { handle as DELETE, handle as GET, handle as HEAD, handle as PATCH, handle as POST, handle as PUT };
