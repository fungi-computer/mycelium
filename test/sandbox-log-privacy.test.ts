import { inspect } from "node:util";
import * as Effect from "effect/Effect";
import * as Logger from "effect/Logger";
import * as Stream from "effect/Stream";
import { expect, it } from "vitest";

import { make } from "../src/effect.js";
import type { SandboxFailureEvent } from "../src/sandbox-failure-event.js";
import { describeFailureChain, GuestThrew } from "../src/sandbox-failure.js";
import { fromTypedSandbox } from "../src/typed-sandbox.js";

// Shaped like a key, and built here so that no scanner takes it for one.
const planted = ["sk", "live", "Qz7".repeat(8)].join("-");
const sentence = "Please tell my sister the diagnosis came back";
const said = `${planted} ${sentence}`;

const failures = [
  {
    what: "a program's own throw",
    failure: new GuestThrew({ name: "RangeError", message: said }),
    kept: ["RangeError"],
  },
  {
    what: "a throw with text for a name",
    failure: new GuestThrew({ name: said, message: said }),
    kept: ["other"],
  },
  {
    what: "a foreign rejection with a nested cause",
    failure: Object.assign(
      new TypeError(said, {
        cause: Object.assign(new Error(said), { code: "ECONNRESET" }),
      }),
      { detail: said },
    ),
    kept: ["TypeError", "ECONNRESET", "sandbox_health_alert"],
  },
];

it.each(failures)(
  "logs $what by class and code, without its words",
  async ({ failure, kept }) => {
    const lines: string[] = [];
    const events: SandboxFailureEvent[] = [];
    await Effect.runPromise(
      Effect.scoped(
        Effect.gen(function* () {
          const runtime = yield* make({
            sandbox: fromTypedSandbox({
              execute: () => Promise.reject(failure),
            }),
            onSandboxFailure: (event) =>
              Effect.sync(() => {
                events.push(event);
              }),
          });
          const lease = yield* runtime.acquire();
          const prepared = yield* lease.executeTool.prepare({
            type: "toolCall",
            id: "failure",
            name: "execute",
            arguments: { code: "return 1" },
          });
          return yield* Effect.flip(Stream.runCollect(prepared.execute()));
        }),
      ).pipe(
        Effect.provide(
          Logger.layer([
            Logger.make((entry) => {
              lines.push(
                inspect([entry.message, entry.cause], { depth: Infinity }),
              );
            }),
          ]),
        ),
      ),
    );
    const log = lines.join("\n");
    expect(log).not.toContain("sk-live");
    expect(log).not.toContain("diagnosis");
    for (const fact of kept) expect(log).toContain(fact);
    // The Team's own record still holds everything.
    expect(JSON.stringify(events[0]?.fields)).toContain("diagnosis");
  },
);

it("keeps the throwing place and drops the message above it", () => {
  const cause = new Error(`${said}\n    at ${planted} (file:1:1)`);
  const logged = describeFailureChain(cause);
  expect(logged.thrownAt).toContain("sandbox-log-privacy.test");
  expect(JSON.stringify(logged)).not.toContain("sk-live");
  expect(describeFailureChain(said)).toEqual({ kind: "non-error" });
});
