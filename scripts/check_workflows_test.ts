import {
  checkAllWorkflows,
  checkGeneratedDeployWorkflow,
  checkWorkflowContent,
  checkWorkflowFile,
  verifyNegativeFixtures,
} from "./check_workflows.ts";

function assertEquals<T>(actual: T, expected: T, message?: string): void {
  const actualJson = JSON.stringify(actual);
  const expectedJson = JSON.stringify(expected);
  if (actualJson !== expectedJson) {
    throw new Error(
      message
        ? `${message}: expected ${expectedJson}, got ${actualJson}`
        : `Expected ${expectedJson}, got ${actualJson}`,
    );
  }
}

Deno.test("repository, example, and generated workflows satisfy policy", async () => {
  await checkAllWorkflows();
  assertEquals(await checkGeneratedDeployWorkflow(), []);
});

Deno.test("negative workflow policy fixtures are rejected for expected reasons", async () => {
  await verifyNegativeFixtures();
});

Deno.test("accepts multi-segment pinned actions and security-events write on PR", () => {
  const yaml = `name: Check
on:
  pull_request:
permissions:
  contents: read
jobs:
  analyze:
    runs-on: ubuntu-latest
    permissions:
      contents: read
      security-events: write
    container:
      image: denoland/deno:2.9.3@sha256:6288db6be1c26473bb9d1843f906d9a219c0dda57fd85de4aac90296951cf6ef
    steps:
      - uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
        with:
          persist-credentials: false
      - uses: github/codeql-action/upload-sarif@2892aa5e19bbd11bc0cff5427e3b750a04d9e3c2 # v4
        with:
          sarif_file: results.sarif
      - name: Safe env usage
        env:
          MSG: \${{ github.event.pull_request.title }}
        run: echo "$MSG"
`;
  assertEquals(checkWorkflowContent("inline.yml", yaml), []);
});

Deno.test("rejects id-token: write and secrets: inherit on pull_request", () => {
  const yaml = `name: Bad PR
on: [pull_request]
permissions:
  contents: read
jobs:
  call:
    permissions:
      contents: read
      id-token: write
    uses: org/repo/.github/workflows/reusable.yml@3d3c42e5aac5ba805825da76410c181273ba90b1 # v1.0.0
    secrets: inherit
`;
  const violations = checkWorkflowContent("bad-pr.yml", yaml);
  assertEquals(violations.length, 2);
});

Deno.test("each expected fixture file exists", async () => {
  const expectedFixtures = [
    "mutable-ref.yml",
    "short-sha.yml",
    "docker-action.yml",
    "unpinned-container.yml",
    "no-permissions.yml",
    "run-interpolation.yml",
    "pr-target.yml",
    "pr-secret.yml",
    "pr-write.yml",
    "missing-persist-credentials.yml",
    "uncommented-sha.yml",
  ];
  for (const name of expectedFixtures) {
    const violations = await checkWorkflowFile(
      `scripts/fixtures/workflows/${name}`,
    );
    assertEquals(violations.length > 0, true, `${name} should fail`);
  }
});

Deno.test("rejects mixed-case Actions/Checkout missing persist-credentials: false", () => {
  const yaml = `name: Mixed Case Checkout
on:
  push:
permissions:
  contents: read
jobs:
  build:
    runs-on: ubuntu-latest
    steps:
      - uses: Actions/Checkout@3d3c42e5aac5ba805825da76410c181273ba90b1 # v7.0.1
`;
  const violations = checkWorkflowContent("mixed-case-checkout.yml", yaml);
  assertEquals(
    violations.some((v) => v.includes("persist-credentials: false")),
    true,
  );
});

Deno.test("rejects pull_request secret expressions containing } or '' in string literals", () => {
  const yaml = `name: Braced Format Secret
on: pull_request
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - name: Bypass attempt with braces in literal
        env:
          OUT: \${{ format('{0}}''}', secrets.TOKEN) }}
        run: echo ok
`;
  const violations = checkWorkflowContent("braced-secret.yml", yaml);
  assertEquals(
    violations.some((v) => v.includes("references secrets")),
    true,
  );
});

Deno.test("rejects unwrapped job.if and step.if secret expressions on pull_request", () => {
  const jobIfYaml = `name: Job If Secret
on: pull_request
permissions:
  contents: read
jobs:
  check:
    if: secrets.MY_TOKEN != ''
    runs-on: ubuntu-latest
    steps:
      - run: echo ok
`;
  const jobViolations = checkWorkflowContent("job-if-secret.yml", jobIfYaml);
  assertEquals(
    jobViolations.some((v) => v.includes("references secrets")),
    true,
  );

  const stepIfYaml = `name: Step If Secret
on: pull_request
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - if: toJSON(secrets) != '{}'
        run: echo ok
`;
  const stepViolations = checkWorkflowContent("step-if-secret.yml", stepIfYaml);
  assertEquals(
    stepViolations.some((v) => v.includes("references secrets")),
    true,
  );
});

Deno.test("allows pull_request expressions with literal text mentioning secrets", () => {
  const yaml = `name: Safe Literal
on: pull_request
permissions:
  contents: read
jobs:
  check:
    if: github.event.pull_request.title != 'secrets.TOKEN'
    runs-on: ubuntu-latest
    steps:
      - if: \${{ contains(github.event.pull_request.body, 'secrets.FOO') }}
        run: echo ok
`;
  assertEquals(checkWorkflowContent("safe-literal.yml", yaml), []);
});

Deno.test("enforces publish.yml trigger, prepare isolation, and OIDC vs contents: write separation", () => {
  const validPublish = `name: Release
on:
  push:
    tags:
      - "*.*.*"
permissions: {}
jobs:
  prepare:
    runs-on: ubuntu-latest
    permissions:
      actions: read
      contents: read
    steps:
      - run: echo ok
  publish:
    needs: prepare
    runs-on: ubuntu-latest
    environment: release
    permissions:
      actions: read
      contents: read
      id-token: write
      packages: write
    steps:
      - run: echo publish
  github-release:
    needs: publish
    runs-on: ubuntu-latest
    permissions:
      contents: write
    steps:
      - run: echo release
`;
  assertEquals(
    checkWorkflowContent(".github/workflows/publish.yml", validPublish),
    [],
  );

  const badTrigger = validPublish.replace(
    `on:\n  push:\n    tags:\n      - "*.*.*"`,
    `on:\n  workflow_dispatch:\n  push:\n    tags:\n      - "*.*.*"`,
  );
  assertEquals(
    checkWorkflowContent("publish.yml", badTrigger).some((v) =>
      v.includes('push.tags: ["*.*.*"]')
    ),
    true,
  );

  const badPrepareEnv = validPublish.replace(
    "  prepare:\n    runs-on: ubuntu-latest",
    "  prepare:\n    runs-on: ubuntu-latest\n    environment: release",
  );
  assertEquals(
    checkWorkflowContent("publish.yml", badPrepareEnv).some((v) =>
      v.includes("prepare job must not declare an environment")
    ),
    true,
  );

  const badPrepareWrite = validPublish.replace(
    "  prepare:\n    runs-on: ubuntu-latest\n    permissions:\n      actions: read\n      contents: read",
    "  prepare:\n    runs-on: ubuntu-latest\n    permissions:\n      actions: read\n      contents: write",
  );
  assertEquals(
    checkWorkflowContent("publish.yml", badPrepareWrite).some((v) =>
      v.includes("prepare job must not request write permissions")
    ),
    true,
  );

  const badPrepareNoActionsRead = validPublish.replace(
    "  prepare:\n    runs-on: ubuntu-latest\n    permissions:\n      actions: read\n      contents: read",
    "  prepare:\n    runs-on: ubuntu-latest\n    permissions:\n      contents: read",
  );
  assertEquals(
    checkWorkflowContent("publish.yml", badPrepareNoActionsRead).some((v) =>
      v.includes("prepare job must declare actions: read")
    ),
    true,
  );

  const combinedPerms = validPublish.replace(
    "    permissions:\n      actions: read\n      contents: read\n      id-token: write\n      packages: write",
    "    permissions:\n      actions: read\n      contents: write\n      id-token: write\n      packages: write",
  );
  assertEquals(
    checkWorkflowContent("publish.yml", combinedPerms).some((v) =>
      v.includes("must separate OIDC publish")
    ),
    true,
  );

  const unprotectedRelease = validPublish.replace("    needs: publish\n", "");
  assertEquals(
    checkWorkflowContent("publish.yml", unprotectedRelease).some((v) =>
      v.includes("must declare or depend on environment: release")
    ),
    true,
  );

  for (
    const cmd of [
      "deno task build",
      "deno task build:targets",
      "deno compile src/main.ts",
      "deno bundle src/main.ts",
    ]
  ) {
    const rebuildRun = validPublish.replace("echo publish", cmd);
    assertEquals(
      checkWorkflowContent("publish.yml", rebuildRun).some((v) =>
        v.includes("instead of running deno build/compile/bundle")
      ),
      true,
      `expected rebuild rejection for run: ${cmd}`,
    );

    const rebuildRunCmd = validPublish.replace(
      "      - run: echo publish",
      `      - uses: devcontainers/ci@513af61f4de4f75d37e4438f184ba4358f0fc1ca # v0.3.1900000450\n        with:\n          runCmd: ${cmd}`,
    );
    assertEquals(
      checkWorkflowContent("publish.yml", rebuildRunCmd).some((v) =>
        v.includes("instead of running deno build/compile/bundle")
      ),
      true,
      `expected rebuild rejection for runCmd: ${cmd}`,
    );
  }

  const missingNeedsPrepare = validPublish.replace("    needs: prepare\n", "");
  assertEquals(
    checkWorkflowContent(".github/workflows/publish.yaml", missingNeedsPrepare)
      .some((v) => v.includes("must declare needs: prepare")),
    true,
  );

  const missingReleaseEnv = validPublish.replace(
    "    environment: release\n",
    "",
  );
  assertEquals(
    checkWorkflowContent("publish.yaml", missingReleaseEnv).some((v) =>
      v.includes("must declare environment: release")
    ),
    true,
  );
});

Deno.test("rejects block-scalar and flow-style pinned uses bypassing trailing version comments", () => {
  const blockScalarUses = `name: Block Scalar Uses
on: pull_request
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: >-
          actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1
        with:
          persist-credentials: false
`;
  assertEquals(
    checkWorkflowContent("block-uses.yml", blockScalarUses).some((v) =>
      v.includes("trailing version comment")
    ),
    true,
  );

  const flowStyleUses = `name: Flow Style Uses
on: pull_request
permissions:
  contents: read
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - { uses: actions/checkout@3d3c42e5aac5ba805825da76410c181273ba90b1, with: { persist-credentials: false } } # v7.0.1
`;
  assertEquals(
    checkWorkflowContent("flow-uses.yml", flowStyleUses).some((v) =>
      v.includes("trailing version comment")
    ),
    true,
  );
});
