import { Hono } from "hono";
import { cacheMiddleware } from "../src/middleware/cache.js";

type FakeUser = { id: string };

function assert(condition: unknown, message: string) {
  if (!condition) throw new Error(message);
}

function assertEqual(actual: unknown, expected: unknown, message: string) {
  assert(Object.is(actual, expected), `${message}: expected ${String(expected)}, got ${String(actual)}`);
}

function assertJson(actual: unknown, expected: unknown, message: string) {
  assert(JSON.stringify(actual) === JSON.stringify(expected), `${message}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
}

const cacheEntries = new Map<string, Response>();
let matchCount = 0;
let putCount = 0;

const cacheDouble = {
  async match(request: Request) {
    matchCount++;
    const response = cacheEntries.get(request.url);
    return response?.clone();
  },
  async put(request: Request, response: Response) {
    putCount++;
    cacheEntries.set(request.url, response.clone());
  },
};

const waitUntilPromises: Promise<unknown>[] = [];
const app = new Hono<{ Variables: { user: FakeUser } }>();
app.use("/private", async (c, next) => {
  const user: FakeUser = { id: c.req.header("x-fake-user") ?? "unknown" };
  c.set("user", user);
  await next();
});
app.get("/private", cacheMiddleware(60), (c) => c.json({ userId: c.get("user").id }));
app.get("/public", cacheMiddleware(60), (c) => c.json({ visibility: "public" }));

Object.assign(globalThis, {
  caches: { default: cacheDouble },
});

async function requestAs(userId: string) {
  return app.fetch(
    new Request("https://example.test/private", {
      headers: {
        authorization: `Bearer fake-${userId}`,
        "x-fake-user": userId,
      },
    }),
    {},
    {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
    } as ExecutionContext,
  );
}

async function requestPublic() {
  return app.fetch(
    new Request("https://example.test/public"),
    {},
    {
      waitUntil(promise: Promise<unknown>) {
        waitUntilPromises.push(promise);
      },
    } as ExecutionContext,
  );
}

cacheEntries.clear();
matchCount = 0;
putCount = 0;

const firstResponse = await requestAs("alice");
const secondResponse = await requestAs("bob");

assertJson(await firstResponse.json(), { userId: "alice" }, "first user response");
assertJson(await secondResponse.json(), { userId: "bob" }, "second user response");
assertEqual(firstResponse.headers.get("cache-control"), "private, no-store", "first response cache policy");
assertEqual(secondResponse.headers.get("cache-control"), "private, no-store", "second response cache policy");
assertEqual(matchCount, 0, "authenticated requests must not read shared cache");
assertEqual(putCount, 0, "authenticated requests must not write shared cache");
assertEqual(waitUntilPromises.length, 0, "authenticated requests must not schedule cache writes");

cacheEntries.clear();
matchCount = 0;
putCount = 0;
waitUntilPromises.length = 0;

const publicMiss = await requestPublic();
await Promise.all(waitUntilPromises);
const publicHit = await requestPublic();

assertJson(await publicMiss.json(), { visibility: "public" }, "public cache miss response");
assertJson(await publicHit.json(), { visibility: "public" }, "public cache hit response");
assertEqual(cacheEntries.get("https://example.test/public")?.headers.get("cache-control"), "public, max-age=60, s-maxage=60", "public cache entry policy");
assertEqual(publicHit.headers.get("x-cf-cache-status"), "HIT", "public response cache hit");
assertEqual(matchCount, 2, "public requests may read shared cache");
assertEqual(putCount, 1, "public cache miss may write shared cache");
