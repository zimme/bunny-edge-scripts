import assert from "node:assert/strict";
import {
  applyUniqueMutation,
  checkMutations,
  DEFAULT_MUTATION_WITNESSES,
  GITOPS_MUTATION_WITNESSES,
} from "./check_mutations.ts";

Deno.test("all 10 DDNS security mutation witnesses are killed by targeted tests", async () => {
  const results = await checkMutations();
  assert.equal(results.length, 10);
  assert.equal(results.length, DEFAULT_MUTATION_WITNESSES.length);
  for (const result of results) {
    assert.equal(result.killed, true);
  }
});

Deno.test("all 8 GitOps security mutation witnesses are killed by targeted tests", async () => {
  const results = await checkMutations({
    packageDir: "packages/bunny-gitops",
    witnesses: GITOPS_MUTATION_WITNESSES,
  });
  assert.equal(results.length, 8);
  assert.equal(results.length, GITOPS_MUTATION_WITNESSES.length);
  for (const result of results) {
    assert.equal(result.killed, true);
  }
});

Deno.test("checkMutations fails cleanly when a mutant survives", async () => {
  await assert.rejects(
    () =>
      checkMutations({
        verifyBaseline: false,
        witnesses: [{
          name: "no-op-survived-mutant",
          file: "src/app.js",
          testFile: "tests/app.test.ts",
          testFilter: "requires HTTPS unless local insecure mode is enabled",
          target: "// @ts-check",
          replacement: "// @ts-check\n// benign no-op mutation",
        }],
      }),
    /Mutation witness "no-op-survived-mutant" survived/,
  );
});

Deno.test("applyUniqueMutation rejects missing or ambiguous snippets", () => {
  assert.throws(
    () =>
      applyUniqueMutation(
        "missing",
        "src/app.js",
        "const a = 1;",
        "const b = 2;",
        "const b = 3;",
      ),
    /target snippet not found/,
  );

  assert.throws(
    () =>
      applyUniqueMutation(
        "ambiguous",
        "src/app.js",
        "return false;\nreturn false;",
        "return false;",
        "return true;",
      ),
    /matched 2 times/,
  );
});
