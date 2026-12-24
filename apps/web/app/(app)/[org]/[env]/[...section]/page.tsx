// Unknown paths inside an organization: "not found", with the menu still there.
import { notFound } from "next/navigation";

export default function UnknownPage() {
  notFound();
}
