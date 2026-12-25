// Every page of the site: the guides in content/docs, and one page per API operation.
import { loader } from "fumadocs-core/source";
import { defineDocs } from "fumadocs-mdx/macro";
import { createOpenAPI } from "fumadocs-openapi/server";
import { apiDocumentForKeys } from "./api-document";

const docs = defineDocs({ dir: "content/docs" });

const openapi = createOpenAPI({ input: { centrava: () => apiDocumentForKeys() as never } });

const reference = await openapi.staticSource({
  baseDir: "api-reference",
  meta: true,
  per: "operation",
  groupBy: "tag",
  // "createCustomer" becomes /api-reference/customers/create-customer.
  name(output) {
    if (output.type !== "operation") return output.item.name;
    const { path, method } = output.item;
    const id = this.document.paths?.[path]?.[method]?.operationId ?? `${method}${path}`;
    return id.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`);
  },
});
for (const file of reference.files) {
  if (file.type === "meta" && file.path === "api-reference/meta.json") file.data.title = "API reference";
}

export const source = loader(
  { docs: docs.toFumadocsSource(), openapi: reference },
  { baseUrl: "/", plugins: [openapi.loaderPlugin()] },
);
