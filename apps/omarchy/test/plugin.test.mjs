import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const bin = (name) => join(root, "bin", name);

function sandbox(t) {
  const home = mkdtempSync(join(tmpdir(), "bubbles test-"));
  t.after(() => rmSync(home, { recursive: true, force: true }));
  return {
    HOME: home,
    PATH: [home, process.env.PATH].join(":"),
    XDG_CONFIG_HOME: join(home, "config"),
    XDG_DATA_HOME: join(home, "data"),
    XDG_BIN_HOME: join(home, "bin"),
  };
}

test("launcher registration is repeatable and respects existing files", (t) => {
  const env = sandbox(t);
  const install = (...args) => execFileSync(bin("install-launcher"), args, { env, stdio: "pipe" });
  const launcher = join(env.XDG_BIN_HOME, "bubbles-tui");
  const desktop = join(env.XDG_DATA_HOME, "applications", "billyjacoby.bubbles.desktop");
  install();
  install();
  assert.equal(readlinkSync(launcher), bin("open"));
  assert.ok(existsSync(desktop));
  rmSync(launcher);
  writeFileSync(launcher, "existing command");
  assert.throws(() => install(), /already in use/);
  install("--remove");
  assert.equal(readFileSync(launcher, "utf8"), "existing command");
  assert.equal(existsSync(desktop), false);
});

test("the symlink focuses the app, ignores unrelated titles and forwards setup", (t) => {
  const env = sandbox(t);
  const stub = (name, script) =>
    writeFileSync(join(env.HOME, name), "#!/bin/sh\n" + script, { mode: 0o755 });
  stub("hyprctl", 'if [ "$1" = clients ]; then echo "$WINDOWS"; else echo "$@" >> "$HOME/focus"; fi');
  stub("xdg-terminal-exec", 'printf "%s\\n" "$@"');
  execFileSync(bin("install-launcher"), [], { env });
  const open = (...args) => execFileSync(join(env.XDG_BIN_HOME, "bubbles-tui"), args, {
    env, encoding: "utf8",
  });
  env.WINDOWS = '[{"class":"browser","title":"Bubbles","address":"0x1"}]';
  assert.ok(open().includes(join(root, "dist/tui.mjs")));
  env.WINDOWS = '[{"initialClass":"bubbles-tui","address":"0xabc"}]';
  assert.equal(open(), "");
  assert.match(readFileSync(join(env.HOME, "focus"), "utf8"), /address:0xabc/);
  assert.match(open("--setup"), /tui\.mjs\n--setup\n$/);
});

test("notification content cannot replace the click action", (t) => {
  const env = sandbox(t);
  writeFileSync(join(env.HOME, "omarchy"), '#!/bin/sh\nprintf "%s\\n" "$@"', { mode: 0o755 });
  const output = execFileSync(bin("notify"), ["--help", "--exec"], { env, encoding: "utf8" });
  assert.deepEqual(output.trim().split("\n").slice(-5), [
    "Bubbles · --help", " --exec", "--exec", "bash", bin("open"),
  ]);
});

test("listener waits for setup and exits for a supervised reload on config removal",
  { timeout: 15000 }, async (t) => {
    const env = sandbox(t);
    const server = createServer((req, res) => {
      res.end(JSON.stringify({ data: [] }));
    });
    server.listen(0, "127.0.0.1");
    await once(server, "listening");
    t.after(() => server.close());
    const child = spawn(bin("listen"), [], { env });
    t.after(() => child.kill());
    const exit = once(child, "exit");
    const [status] = await once(child.stdout, "data");
    assert.match(status.toString(), /Setup required/);
    const config = join(env.XDG_CONFIG_HOME, "bubbles", "config.json");
    mkdirSync(join(env.XDG_CONFIG_HOME, "bubbles"), { recursive: true });
    const requested = once(server, "request");
    writeFileSync(config, JSON.stringify({
      serverUrl: "http://127.0.0.1:" + server.address().port,
      password: crypto.randomUUID(),
    }), { mode: 0o600 });
    const [request] = await requested;
    assert.equal(request.url.split("?")[0], "/api/v1/message/query");
    rmSync(config);
    assert.deepEqual(await exit, [0, null]);
  });
