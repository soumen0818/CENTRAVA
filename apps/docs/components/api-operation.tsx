"use client";

import { createCodeUsageGeneratorRegistry } from "fumadocs-openapi/requests/generators";
import { curl } from "fumadocs-openapi/requests/generators/curl";
import { createOpenAPIPage } from "fumadocs-openapi/ui";

const codeUsages = createCodeUsageGeneratorRegistry();
codeUsages.add("curl", {
  ...curl,
  // Without the "try it" form nobody enters a key, and the example would end at "Bearer ".
  generate: (data, context) => curl.generate(data, context).replace("Bearer '", "Bearer ck_test_…'"),
});

/** One API operation. No "try it" form: an API key does not belong in a documentation page. */
export const ApiOperation = createOpenAPIPage({ codeUsages, playground: { enabled: false } });
