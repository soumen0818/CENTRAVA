// @vitest-environment jsdom
import { act } from "react";
import { hydrateRoot, type Root } from "react-dom/client";
import { renderToString } from "react-dom/server";
import { afterEach, expect, it } from "vitest";
import { CreateOrganizationForm } from "./create-organization-form.js";

let root: Root | undefined;
afterEach(() => {
  act(() => root?.unmount());
  document.body.replaceChildren();
});

/** The page as the server sent it, with text typed into it, and only then React. */
function typedBeforeReact(typed: Record<string, string>) {
  const page = document.createElement("div");
  page.innerHTML = renderToString(<CreateOrganizationForm />);
  document.body.append(page);
  const field = (id: string) => page.querySelector<HTMLInputElement>(`#${id}`) as HTMLInputElement;
  for (const [id, value] of Object.entries(typed)) field(id).value = value;
  act(() => {
    root = hydrateRoot(page, <CreateOrganizationForm />);
  });
  return field;
}

it("makes the URL name from a name typed before the page was ready", () => {
  const field = typedBeforeReact({ name: "Fresh Shop" });
  expect(field("name").value).toBe("Fresh Shop");
  expect(field("slug").value).toBe("fresh-shop");
});

it("keeps a URL name typed before the page was ready", () => {
  expect(typedBeforeReact({ name: "Fresh Shop", slug: "shop" })("slug").value).toBe("shop");
});
