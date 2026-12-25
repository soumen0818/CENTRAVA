import { defineConfig } from "fumadocs-mdx/config";

// How MDX is compiled. This dark theme's comments are readable (WCAG AA); the default's are not.
export default defineConfig({
  mdxOptions: { rehypeCodeOptions: { themes: { light: "github-light", dark: "github-dark-default" } } },
});
