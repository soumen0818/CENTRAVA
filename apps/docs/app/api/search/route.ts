import { createFromSource } from "fumadocs-core/search/server";
import { source } from "../../../lib/source";

/** Search over all pages, answered by this server: no third party sees what people look for. */
export const { GET } = createFromSource(source, { language: "english" });
