// A client whose API is a list of prepared answers, one per attempt.
import { Centrava, type CentravaOptions } from "../src/client.js";

export const KEY = "ck_test_AbCd1234_notARealKey";
export const BASE_URL = "https://api.centrava.test";

export type Answer = Response | Error | ((request: Request) => Response | Promise<Response>);

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}): Response =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", "centrava-request-id": "req_1", ...headers },
  });

export const problem = (status: number, code: string, headers: Record<string, string> = {}): Response =>
  json({ type: "about:blank", title: "T", status, code, detail: "What went wrong.", request_id: "req_1" }, status, {
    "content-type": "application/problem+json",
    ...headers,
  });

export const page = (ids: string[], next: string | null = null): Response =>
  json({ object: "list", data: ids.map((id) => ({ id })), has_more: next !== null, next_cursor: next });

/** Answers in order. The last one repeats. */
export function fakeApi(answers: Answer[], options: Partial<CentravaOptions> = {}) {
  const requests: Request[] = [];
  const centrava = new Centrava({
    apiKey: KEY,
    baseUrl: BASE_URL,
    fetch: async (input, init) => {
      const request = new Request(input, init);
      requests.push(request);
      const answer = answers[Math.min(requests.length, answers.length) - 1];
      if (answer instanceof Error) throw answer;
      if (typeof answer === "function") return answer(request);
      return (answer as Response).clone();
    },
    ...options,
  });
  return { centrava, requests };
}
