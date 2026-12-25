// The API reference shows what an API key may do: the part of the OpenAPI document an integration
// can use, and the same operations the SDK offers. The rest is for the dashboard.
import document from "@centrava/schemas/openapi.json" with { type: "json" };

type Parameter = { readonly name: string } | { readonly $ref: string };

interface Operation {
  readonly operationId: string;
  readonly tags: readonly string[];
  readonly description?: string;
  readonly security?: readonly object[];
  readonly parameters?: readonly Parameter[];
  readonly "x-centrava-permission"?: string;
}

const METHODS = ["get", "post", "put", "patch", "delete"] as const;

const keyPermissions: ReadonlySet<string> = new Set(
  document.paths["/v1/api-keys"].post.requestBody.content["application/json"].schema.properties.permissions.items.enum,
);

/** Shared parameters that only the dashboard sends: `Centrava-Environment` and `Centrava-Organization`. */
const { Environment, Organization, ...sharedParameters } = document.components.parameters;
const DASHBOARD_HEADERS: ReadonlySet<string> = new Set([Environment.name, Organization.name]);
const DASHBOARD_REFERENCES = /^#\/components\/parameters\/(Environment|Organization)$/;

function forIntegrations(parameter: Parameter): boolean {
  return "$ref" in parameter ? !DASHBOARD_REFERENCES.test(parameter.$ref) : !DASHBOARD_HEADERS.has(parameter.name);
}

function forApiKeys(operation: Operation): Operation | undefined {
  const permission = operation["x-centrava-permission"];
  if (permission === undefined || !keyPermissions.has(permission)) return undefined;
  return {
    ...operation,
    description: `${operation.description ?? ""}\n\nNeeds the permission \`${permission}\`.`.trim(),
    // Not the dashboard's session cookie.
    security: [{ apiKey: [] }],
    parameters: (operation.parameters ?? []).filter(forIntegrations),
  };
}

export function apiDocumentForKeys() {
  const paths: Record<string, Record<string, unknown>> = {};
  for (const [path, item] of Object.entries<Record<string, unknown>>(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method] && forApiKeys(item[method] as Operation);
      if (operation) paths[path] = { ...paths[path], [method]: operation };
    }
  }
  return {
    ...document,
    components: { ...document.components, parameters: sharedParameters },
    // There is no hosted API yet: this is a local installation.
    servers: [{ url: "http://localhost:4000", description: "Your own installation" }],
    paths,
  };
}
