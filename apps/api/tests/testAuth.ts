import type { createApp } from "../src/app";

const cookieCache = new WeakMap<object, Promise<string>>();

export function extractSessionCookie(res: Response): string {
  const setCookie = res.headers.get("set-cookie");
  if (!setCookie) {
    throw new Error(`Expected set-cookie header (status ${res.status})`);
  }
  const firstSegment = setCookie.split(";")[0]?.trim();
  if (!firstSegment || !firstSegment.startsWith("budget_session=")) {
    throw new Error(`Unexpected set-cookie value: ${setCookie}`);
  }
  return firstSegment;
}

export function getTestAuthCookie(app: ReturnType<typeof createApp>): Promise<string> {
  const cached = cookieCache.get(app);
  if (cached) return cached;

  const promise = (async () => {
    const res = await app.handle(
      new Request("http://localhost/api/auth/setup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Test Admin",
          email: "admin@test.local",
          password: "test-password-123",
          budgetName: "Personal Budget",
        }),
      })
    );
    if (!res.ok) {
      const text = await res.text();
      throw new Error(`Test auth setup failed (${res.status}): ${text}`);
    }
    return extractSessionCookie(res);
  })();

  cookieCache.set(app, promise);
  return promise;
}

export async function withAuthCookie(
  app: ReturnType<typeof createApp>,
  init?: RequestInit
): Promise<RequestInit> {
  const cookie = await getTestAuthCookie(app);
  const headers = new Headers(init?.headers);
  if (!headers.has("cookie")) {
    headers.set("cookie", cookie);
  }
  return { ...init, headers };
}
