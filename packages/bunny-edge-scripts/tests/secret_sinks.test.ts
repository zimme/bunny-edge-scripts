import assert from "node:assert/strict";
import {
  deliverClientSecret,
  generateClientSecret,
  validatePasswordManagerEntry,
  validateSshDestination,
  writeSecretFile,
  writeSecretViaSsh,
} from "../src/secret_sinks.ts";

Deno.test("generateClientSecret produces strong printable ASCII without whitespace or commas", () => {
  const secret = generateClientSecret();
  assert.equal(secret.length, 48);
  assert.equal(/^[\x21-\x7E]+$/.test(secret), true);
  assert.equal(secret.includes(","), false);
});

Deno.test("writeSecretFile writes mode 0600 and rejects leaf and intermediate symlinks", async () => {
  const dir = await Deno.makeTempDir({ prefix: "secret-sink-test-" });
  try {
    const filePath = `${dir}/router.secret`;
    await writeSecretFile(filePath, "top-secret-value");
    assert.equal(await Deno.readTextFile(filePath), "top-secret-value\n");
    const stat = await Deno.stat(filePath);
    if (stat.mode !== null) {
      assert.equal(stat.mode & 0o777, 0o600);
    }

    const external = `${dir}/external.txt`;
    await Deno.writeTextFile(external, "unchanged");
    const link = `${dir}/link.secret`;
    await Deno.symlink(external, link);
    await assert.rejects(() => writeSecretFile(link, "new-value"), /symlink/);
    assert.equal(await Deno.readTextFile(external), "unchanged");

    const realSubdir = `${dir}/real-subdir`;
    await Deno.mkdir(realSubdir);
    const dirLink = `${dir}/dir-link`;
    await Deno.symlink(realSubdir, dirLink);
    await assert.rejects(
      () => writeSecretFile(`${dirLink}/nested.secret`, "new-value"),
      /symlink/,
    );
    await assert.rejects(() => Deno.lstat(`${realSubdir}/nested.secret`));

    if (Deno.build.os === "darwin") {
      const tmpName = `bunny-darwin-tmp-test-${crypto.randomUUID()}.secret`;
      const tmpPath = `/tmp/${tmpName}`;
      try {
        await writeSecretFile(tmpPath, "darwin-tmp-secret");
        assert.equal(
          await Deno.readTextFile(tmpPath),
          "darwin-tmp-secret\n",
        );
      } finally {
        await Deno.remove(tmpPath).catch(() => {});
      }
      await assert.rejects(() => writeSecretFile("/var", "nope"), /symlink/);
    }
  } finally {
    await Deno.remove(dir, { recursive: true });
  }
});

Deno.test("validateSshDestination and writeSecretViaSsh pass secret on stdin without leaking", async () => {
  validateSshDestination("router@192.168.1.1", "/etc/inadyn/router.secret");
  assert.throws(() => validateSshDestination("-oProxyCommand=bad", "/etc/a"));
  assert.throws(() => validateSshDestination("host", "/etc/../passwd"));
  assert.throws(() => validateSshDestination("host", "/etc/a;id"));

  let capturedArgs: string[] = [];
  let capturedStdin = "";
  const secret = "very-strong-generated-client-secret-123456";
  await writeSecretViaSsh({
    host: "admin@storage.local",
    remotePath: "/etc/ddns/router.secret",
    secret,
    runCommand: (_cmd, args, options) => {
      capturedArgs = args;
      capturedStdin = options?.stdin ?? "";
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: "",
        stderr: "",
      });
    },
  });
  assert.equal(capturedArgs.includes(secret), false);
  assert.equal(capturedStdin, `${secret}\n`);
  assert.equal(capturedArgs[0], "-T");
  assert.equal(capturedArgs[1], "--");
  assert.equal(
    capturedArgs[3],
    "[ ! -L '/etc/ddns/router.secret' ] && umask 077 && cat > '/etc/ddns/router.secret' && chmod 600 '/etc/ddns/router.secret'",
  );
});

Deno.test("password manager sink validates entry names and hides secret from output", async () => {
  validatePasswordManagerEntry("home/ddns-router");
  assert.throws(() => validatePasswordManagerEntry("../evil"));
  assert.throws(() => validatePasswordManagerEntry("-flag"));

  const res = await deliverClientSecret({
    client: "router",
    sink: "pass",
    entry: "home/ddns-router",
    secret: "super-secret-value-12345678901234567890",
    runCommand: (_cmd, args, options) => {
      assert.equal(args.includes("--echo"), false);
      assert.equal(options?.stdin?.includes("super-secret-value"), true);
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: "",
        stderr: "",
      });
    },
  });
  assert.equal(res.secretShown, false);
  assert.equal(JSON.stringify(res).includes("super-secret-value"), false);

  const opSecret = "op-secret-value-123456789012345678901234";
  const opRes = await deliverClientSecret({
    client: "nas",
    sink: "op",
    entry: "bunny-ddns-nas",
    secret: opSecret,
    runCommand: (cmd, args, options) => {
      assert.equal(cmd, "op");
      assert.equal(args.includes(opSecret), false);
      assert.deepEqual(args, [
        "item",
        "create",
        "--category=password",
        "--title=bunny-ddns-nas",
        "-",
      ]);
      const payload = JSON.parse(options?.stdin ?? "{}") as {
        title: string;
        category: string;
        fields: Array<{ id: string; value: string }>;
      };
      assert.equal(payload.title, "bunny-ddns-nas");
      assert.equal(payload.category, "PASSWORD");
      assert.deepEqual(payload.fields, [{ id: "password", value: opSecret }]);
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: "",
        stderr: "",
      });
    },
  });
  assert.equal(opRes.secretShown, false);

  const keychainSecret = "keychain-secret-!@#$-12345678901234567890";
  const expectedHex = Array.from(
    new TextEncoder().encode(keychainSecret),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const keychainRes = await deliverClientSecret({
    client: "mac-client",
    sink: "keychain",
    entry: "bunny-ddns/mac-client",
    secret: keychainSecret,
    runCommand: (cmd, args, options) => {
      assert.equal(cmd, "security");
      assert.deepEqual(args, ["-i"]);
      assert.equal(args.join(" ").includes(keychainSecret), false);
      assert.equal(args.join(" ").includes(expectedHex), false);
      assert.equal(
        options?.stdin,
        `add-generic-password -U -s bunny-edge-scripts -a bunny-ddns/mac-client -X ${expectedHex}\n`,
      );
      return Promise.resolve({
        success: true,
        code: 0,
        stdout: "",
        stderr: "",
      });
    },
  });
  assert.equal(keychainRes.secretShown, false);

  await assert.rejects(
    () =>
      deliverClientSecret({
        client: "mac-client",
        sink: "keychain",
        entry: "bunny-ddns/mac-client",
        secret: keychainSecret,
        runCommand: () =>
          Promise.resolve({
            success: false,
            code: 1,
            stdout: "",
            stderr: `command failed with ${keychainSecret} and ${expectedHex}`,
          }),
      }),
    (err: unknown) => {
      const msg = err instanceof Error ? err.message : String(err);
      assert.equal(msg.includes(keychainSecret), false);
      assert.equal(msg.includes(expectedHex), false);
      return true;
    },
  );
});

Deno.test("terminal sink rejects non-TTY and hides secret from return value on TTY", async () => {
  await assert.rejects(
    () =>
      deliverClientSecret({
        client: "router",
        sink: "terminal",
        secret: "terminal-secret-value-12345678901234567890",
        isTerminal: false,
      }),
    /interactive private terminal/,
  );

  let output = "";
  const secret = "terminal-secret-value-12345678901234567890";
  const res = await deliverClientSecret({
    client: "router",
    sink: "terminal",
    secret,
    isTerminal: true,
    write: (text) => {
      output += text;
    },
  });
  assert.equal(res.secretShown, false);
  assert.equal(res.destination, "private-terminal");
  assert.equal(JSON.stringify(res).includes(secret), false);
  assert.equal(output.includes(secret), true);
});
